import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { getOptionsToken } from '@nestjs/throttler';
import { randomUUID } from 'crypto';
import { Connection, Model } from 'mongoose';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module.js';
import { HttpExcpetionFilter } from '../src/common/filters/http-exception.filter.js';
import { MongoseExceptionFilter } from '../src/common/filters/mongoose-exception.filter.js';
import { TransformInterceptor } from '../src/common/interceptors/transform.interceptor.js';
import { OrderStatus } from '../src/order/entity/order.entity.js';
import { Product } from '../src/product/entity/product.entity.js';
import { Department } from '../src/user/entities/user.entity.js';
import { RefreshToken } from '../src/user/schemas/refresh-token.schema.js';

describe('Orders & Auth Flow (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let mongoConnection: Connection;
  let refreshTokenModel: Model<RefreshToken>;
  let accessToken: string;
  let registeredUserId: string;
  let seededProduct: Product;
  let createdOrderId: string;

  const INITIAL_STOCK = 10;
  const PRODUCT_PRICE = 15_000_000;

  const testUser = {
    name: 'E2E Tester',
    email: 'e2e.tester@example.com',
    age: 25,
    department: Department.IT,
    isManager: false,
    password: 'StrongPassword@123',
  };

  // 1. Khởi tạo toàn bộ ứng dụng và kết nối PostgreSQL + MongoDB trước khi chạy
  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      // Nới lỏng limit của ThrottlerModule (mặc định 5 req / 10s) để suite e2e không bị 429
      .overrideProvider(getOptionsToken())
      .useValue({
        throttlers: [{ ttl: 10_000, limit: 1_000 }],
      })
      .compile();

    app = moduleFixture.createNestApplication();

    // Quan trọng: Cấu hình Global Pipes / Filters / Interceptors giống như trong src/main.ts
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    app.useGlobalFilters(
      new HttpExcpetionFilter(),
      new MongoseExceptionFilter(),
    );
    app.useGlobalInterceptors(new TransformInterceptor());

    await app.init();

    // Lấy kết nối cả TypeORM (PostgreSQL) và Mongoose (MongoDB) để dọn dẹp dữ liệu
    dataSource = moduleFixture.get<DataSource>(DataSource);
    mongoConnection = moduleFixture.get<Connection>(getConnectionToken());
    refreshTokenModel = moduleFixture.get<Model<RefreshToken>>(
      getModelToken(RefreshToken.name),
    );

    await cleanDatabase(dataSource, mongoConnection);

    // Seed sẵn sản phẩm trong PostgreSQL vì OrderService kiểm tra tồn kho từ bảng products
    const productRepo = dataSource.getRepository(Product);
    seededProduct = await productRepo.save(
      productRepo.create({
        name: 'Laptop E2E Pro',
        price: PRODUCT_PRICE,
        stock: INITIAL_STOCK,
      }),
    );
  }, 30_000);

  // 2. Dọn dẹp cả 2 DB và đóng kết nối sau khi chạy xong toàn bộ suite
  afterAll(async () => {
    await cleanDatabase(dataSource, mongoConnection);
    if (app) {
      await app.close();
    }
  }, 30_000);

  // --- LUỒNG 1: XÁC THỰC (AUTHENTICATION - MONGODB) ---
  describe('Authentication Flow', () => {
    it('POST /auth/register - should fail validation with invalid payload (400)', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/register')
        .send({ email: 'not-an-email' })
        .expect(400);

      expect(response.body.statusCode).toBe(400);
      expect(response.body).toHaveProperty('message');
    });

    it('POST /auth/register - should register a new user (201)', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/register')
        .send(testUser)
        .expect(201);

      expect(response.body.statusCode).toBe(201);
      expect(response.body.message).toBe('Success');

      const { user } = response.body.data;
      expect(user).toHaveProperty('id');
      expect(user).toMatchObject({
        name: testUser.name,
        email: testUser.email,
        age: testUser.age,
        department: testUser.department,
        isManager: testUser.isManager,
      });
      // Đảm bảo thông tin nhạy cảm không bị lộ trong response
      expect(user).not.toHaveProperty('password');
      expect(user).not.toHaveProperty('passwordHash');
      expect(user).not.toHaveProperty('balance');

      registeredUserId = user.id;
    });

    it('POST /auth/register - should reject duplicate email (400)', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/register')
        .send(testUser)
        .expect(400);

      expect(response.body.statusCode).toBe(400);
      expect(response.body.message).toContain('Email đã được sử dụng');
    });

    it('POST /auth/login - should reject wrong password (400)', async () => {
      const response = await request(app.getHttpServer())
        .post('/auth/login')
        .send({
          email: testUser.email,
          password: 'WrongPassword@123',
        })
        .expect(400);

      expect(response.body.statusCode).toBe(400);
      expect(response.body.message).toContain('Sai mật khẩu');
    });

    it('POST /auth/login - should authenticate and return JWT tokens (201)', async () => {
      // AuthController.login dùng @Post('login') không kèm @HttpCode(200) nên trả về 201
      const response = await request(app.getHttpServer())
        .post('/auth/login')
        .send({
          email: testUser.email,
          password: testUser.password,
        })
        .expect(201);

      expect(response.body.data.user.email).toBe(testUser.email);
      expect(response.body.data.tokens).toHaveProperty('accessToken');
      expect(response.body.data.tokens).toHaveProperty('refreshToken');

      accessToken = response.body.data.tokens.accessToken;
    });

    it('GET /auth/me - should reject unauthenticated request (401)', async () => {
      await request(app.getHttpServer()).get('/auth/me').expect(401);
    });

    it('GET /auth/me - should return authenticated user profile (200)', async () => {
      const response = await request(app.getHttpServer())
        .get('/auth/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      expect(response.body.data).toMatchObject({
        id: registeredUserId,
        email: testUser.email,
        name: testUser.name,
      });
      expect(response.body.data).not.toHaveProperty('passwordHash');
    });
  });

  // --- LUỒNG 2: NGHIỆP VỤ & BẢO MẬT (ORDERS CRUD + JWT GUARD - POSTGRESQL) ---
  describe('Orders Protected Endpoints', () => {
    it('POST /orders - should reject unauthenticated request (401)', async () => {
      await request(app.getHttpServer())
        .post('/orders')
        .send({
          customerName: 'E2E Tester',
          items: [{ productId: seededProduct.id, quantity: 2 }],
        })
        .expect(401);
    });

    it('POST /orders - should fail validation with invalid payload (400)', async () => {
      const response = await request(app.getHttpServer())
        .post('/orders')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({
          customerName: 'E2E Tester',
          items: [{ productId: seededProduct.id, quantity: -5 }], // Số lượng âm -> vi phạm @Min(1)
        })
        .expect(400);

      // HttpExcpetionFilter hiện trả về { statusCode, message: exception.message, timestamp }
      expect(response.body.statusCode).toBe(400);
      expect(response.body).toHaveProperty('message');
    });

    it('POST /orders - should fail when product does not exist (404)', async () => {
      const response = await request(app.getHttpServer())
        .post('/orders')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({
          customerName: 'E2E Tester',
          items: [{ productId: randomUUID(), quantity: 1 }],
        })
        .expect(404);

      expect(response.body.statusCode).toBe(404);
      expect(response.body.message).toContain('Không tìm thấy sản phẩm');
    });

    it('POST /orders - should fail when quantity exceeds stock (400)', async () => {
      const response = await request(app.getHttpServer())
        .post('/orders')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({
          customerName: 'E2E Tester',
          items: [{ productId: seededProduct.id, quantity: INITIAL_STOCK + 5 }],
        })
        .expect(400);

      expect(response.body.statusCode).toBe(400);
      expect(response.body.message).toContain('quá số lượng tồn kho');
    });

    it('POST /orders - should create an order and decrement stock (201)', async () => {
      const orderPayload = {
        customerName: 'E2E Tester',
        note: 'Giao tại Thủ Đức, TP.HCM',
        items: [{ productId: seededProduct.id, quantity: 2 }],
      };

      const response = await request(app.getHttpServer())
        .post('/orders')
        .set('Authorization', `Bearer ${accessToken}`)
        .send(orderPayload)
        .expect(201);

      const order = response.body.data;
      expect(order).toMatchObject({
        customerName: orderPayload.customerName,
        note: orderPayload.note,
        status: OrderStatus.PENDING,
        totalAmount: PRODUCT_PRICE * 2,
      });
      expect(order.code).toMatch(/^ORD-[A-F0-9]{8}$/);
      expect(order.items).toHaveLength(1);
      expect(order.items[0]).toMatchObject({
        productId: seededProduct.id,
        productName: seededProduct.name,
        unitPrice: PRODUCT_PRICE,
        quantity: 2,
      });

      createdOrderId = order.id;

      // Kiểm tra tồn kho trong PostgreSQL đã bị trừ đúng 2 sản phẩm
      const updatedProduct = await dataSource
        .getRepository(Product)
        .findOneBy({ id: seededProduct.id });
      expect(updatedProduct?.stock).toBe(INITIAL_STOCK - 2);
    });

    it('GET /orders/:id - should reject invalid UUID parameter (400)', async () => {
      const response = await request(app.getHttpServer())
        .get('/orders/not-a-valid-uuid')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(400);

      expect(response.body.message).toContain('Validation failed');
    });

    it('GET /orders/:id - should retrieve the created order from DB (200)', async () => {
      const response = await request(app.getHttpServer())
        .get(`/orders/${createdOrderId}`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      const order = response.body.data;
      expect(order.id).toBe(createdOrderId);
      expect(order.customerName).toBe('E2E Tester');
      expect(order.note).toBe('Giao tại Thủ Đức, TP.HCM');
      expect(order.totalAmount).toBe(PRODUCT_PRICE * 2);
      expect(order.items).toHaveLength(1);
    });

    it('GET /orders - should list orders and users with pagination (200)', async () => {
      const response = await request(app.getHttpServer())
        .get('/orders?page=1&limit=10')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      const { orders, users, total, page, limit } = response.body.data;
      expect(total).toBe(1);
      expect(page).toBe(1);
      expect(limit).toBe(10);
      expect(orders).toHaveLength(1);
      expect(orders[0].id).toBe(createdOrderId);
      expect(users).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ email: testUser.email }),
        ]),
      );
    });

    it('PATCH /orders/:id/cancel - should cancel order and restore product stock (200)', async () => {
      const response = await request(app.getHttpServer())
        .patch(`/orders/${createdOrderId}/cancel`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      expect(response.body.data.id).toBe(createdOrderId);
      expect(response.body.data.status).toBe(OrderStatus.CANCELLED);

      // Kiểm tra tồn kho trong PostgreSQL đã được hoàn trả về ban đầu
      const restoredProduct = await dataSource
        .getRepository(Product)
        .findOneBy({ id: seededProduct.id });
      expect(restoredProduct?.stock).toBe(INITIAL_STOCK);
    });

    it('PATCH /orders/:id/cancel - should reject cancelling an already cancelled order (400)', async () => {
      const response = await request(app.getHttpServer())
        .patch(`/orders/${createdOrderId}/cancel`)
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(400);

      expect(response.body.statusCode).toBe(400);
      expect(response.body.message).toBe('Đơn hàng bị hủy trước đó');
    });
  });

  // --- LUỒNG 3: ĐĂNG XUẤT (REVOKE REFRESH TOKEN) ---
  describe('Logout Flow', () => {
    it('POST /auth/logout - should revoke user refresh tokens (201)', async () => {
      await request(app.getHttpServer())
        .post('/auth/logout')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(201);

      const tokens = await refreshTokenModel
        .find({ userId: registeredUserId })
        .lean()
        .exec();
      expect(tokens.length).toBeGreaterThan(0);
      expect(tokens.every((token) => token.revoked)).toBe(true);
    });
  });
});

// Hàm helper dọn sạch dữ liệu cả PostgreSQL (TypeORM) lẫn MongoDB (Mongoose)
// để đảm bảo tính độc lập (Isolation) giữa các lần chạy test.
// Lưu ý: chỉ chạy trên database test/dev chuyên dụng vì sẽ xóa toàn bộ dữ liệu.
async function cleanDatabase(
  dataSource?: DataSource,
  mongoConnection?: Connection,
) {
  const pgDbName = String(dataSource?.options.database ?? '');
  const mongoDbName = mongoConnection?.name ?? '';

  if (!pgDbName.includes('test') || !mongoDbName.includes('test')) {
    throw new Error(
      `Refusing to wipe non-test DB (pg="${pgDbName}", mongo="${mongoDbName}")`,
    );
  }

  if (dataSource?.isInitialized) {
    const tableNames = dataSource.entityMetadatas
      .map((entity) => `"${entity.tableName}"`)
      .join(', ');

    if (tableNames) {
      await dataSource.query(
        `TRUNCATE TABLE ${tableNames} RESTART IDENTITY CASCADE;`,
      );
    }
  }

  if (mongoConnection?.readyState === 1) {
    const collections = Object.values(mongoConnection.collections);
    await Promise.all(
      collections.map((collection) => collection.deleteMany({})),
    );
  }
}
