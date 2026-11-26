import { jest } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { AuthService } from './auth.service.js';
import { UserRepository } from '../user/repositories/user.repository.js';
import { JwtService } from '@nestjs/jwt';
import { AppConfigService } from '../config/config.service.js';
import { getModelToken } from '@nestjs/mongoose';
import { RefreshToken } from '../user/schemas/refresh-token.schema.js';
import { PasswordHasher } from './password-hasher.service.js';
import { Department } from '../user/entities/user.entity.js';
import { CreateUserDto } from '../user/dto/create-user.dto.js';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { LoginRequestDto } from './dto/request.dto.js';
import { createHash } from 'crypto';

/**
 * UserRepository
 * PasswordHasher
 * AppConfigService
 * JwtService
 */

describe('AuthService', () => {
  let service: AuthService;

  let userRepository: jest.Mocked<
    Pick<
      UserRepository,
      | 'create'
      | 'findByEmail'
      | 'findById'
      | 'findCredentials'
      | 'updatePasswordHash'
    >
  >;

  let jwtService: {
    signAsync: jest.Mock<(...args: any[]) => Promise<string>>;
  };

  let passwordHasher: jest.Mocked<
    Pick<PasswordHasher, 'hash' | 'needsRehash' | 'verify'>
  >;

  let appConfigService: jest.Mocked<Pick<AppConfigService, 'jwt'>>;

  let refreshTokenModel: any;

  beforeEach(async () => {
    userRepository = {
      findByEmail: jest.fn(),
      create: jest.fn(),
      findCredentials: jest.fn(),
      updatePasswordHash: jest.fn(),
      findById: jest.fn(),
    };

    passwordHasher = {
      hash: jest.fn(),
      verify: jest.fn(),
      needsRehash: jest.fn(),
    };

    jwtService = {
      signAsync: jest.fn(),
    };

    appConfigService = {
      jwt: jest.fn<AppConfigService['jwt']>().mockReturnValue({
        access: {
          secret: 'access-secret',
          expiresIn: 900,
        },
        refresh: {
          secret: 'refresh-secret',
          expiresIn: 604800,
        },
      }),
    };

    refreshTokenModel = Object.assign(
      jest.fn().mockImplementation((data: any) => ({
        ...data,
        save: jest
          .fn<() => Promise<any>>()
          .mockResolvedValue({ toObject: jest.fn() }),
      })),
      {
        findOne: jest.fn(),
        updateMany: jest.fn(),
        findByIdAndUpdate: jest.fn(),
      },
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: UserRepository, useValue: userRepository },
        { provide: JwtService, useValue: jwtService },
        { provide: PasswordHasher, useValue: passwordHasher },
        { provide: AppConfigService, useValue: appConfigService },
        {
          provide: getModelToken(RefreshToken.name),
          useValue: refreshTokenModel,
        },
      ],
    }).compile();
    service = module.get<AuthService>(AuthService);
  });

  // afterEach(() => jest.resetAllMocks());

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('register', () => {
    const dto = {
      email: 'test@example.com',
      password: '12345678',
      name: 'NghiaTran',
      department: Department.IT,
      isManager: false,
      age: 25,
    } as CreateUserDto;

    it('should register successfully', async () => {
      const createdUser = {
        id: 'user-1',
        email: dto.email,
        name: dto.name,
        age: dto.age,
        department: dto.department,
        isManager: dto.isManager,
      };

      userRepository.findByEmail.mockResolvedValue(null);
      passwordHasher.hash.mockResolvedValue('hashed-password');
      userRepository.create.mockResolvedValue(createdUser);

      const result = await service.register(dto);

      expect(userRepository.findByEmail).toHaveBeenCalledWith(dto.email);
      expect(passwordHasher.hash).toHaveBeenCalledWith(dto.password);
      expect(userRepository.create).toHaveBeenCalledWith({
        ...dto,
        passwordHash: 'hashed-password',
      });

      expect(result).toEqual({
        user: createdUser,
        token: 'valid',
      });
    });

    it('should throw BadRequestException when email already exists', async () => {
      userRepository.findByEmail.mockResolvedValue({
        id: 'existing-user',
        email: dto.email,
        name: dto.name,
        age: dto.age,
        department: dto.department,
        isManager: dto.isManager,
      });

      await expect(service.register(dto)).rejects.toThrow(BadRequestException);

      expect(passwordHasher.hash).not.toHaveBeenCalled();
      expect(userRepository.create).not.toHaveBeenCalled();
    });
  });

  describe('login', () => {
    const dto = {
      email: 'test@example.com',
      password: '12345678',
    } as LoginRequestDto;

    const foundUser = {
      user: {
        id: 'user-1',
        email: dto.email,
        name: 'test',
        age: 25,
        department: Department.IT,
        isManager: false,
      },
      passwordHash: 'old-hash',
    };

    it('should login successfully', async () => {
      userRepository.findCredentials.mockResolvedValue(foundUser);
      passwordHasher.verify.mockResolvedValue(true);
      passwordHasher.needsRehash.mockReturnValue(false);

      jwtService.signAsync
        .mockResolvedValueOnce('access-token')
        .mockResolvedValueOnce('refresh-token');

      const result = await service.login(dto);

      expect(userRepository.findCredentials).toHaveBeenCalledWith(dto.email);
      expect(passwordHasher.verify).toHaveBeenCalledWith(
        dto.password,
        foundUser.passwordHash,
      );
      expect(jwtService.signAsync).toHaveBeenCalledTimes(2);

      expect(result).toEqual({
        user: foundUser.user,
        tokens: {
          accessToken: 'access-token',
          refreshToken: 'refresh-token',
        },
      });

      expect(refreshTokenModel).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-1',
          revoked: false,
        }),
      );
    });

    it('should throw BadRequestException when password is invalid', async () => {
      userRepository.findCredentials.mockResolvedValue(foundUser);
      passwordHasher.verify.mockResolvedValue(false);

      await expect(service.login(dto)).rejects.toThrow(BadRequestException);

      expect(jwtService.signAsync).not.toHaveBeenCalled();
      expect(refreshTokenModel).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when user does not exist', async () => {
      userRepository.findCredentials.mockResolvedValue(null);
      passwordHasher.verify.mockResolvedValue(false);

      await expect(service.login(dto)).rejects.toThrow(BadRequestException);

      expect(passwordHasher.verify).toHaveBeenCalledWith(
        dto.password,
        undefined,
      );

      expect(jwtService.signAsync).not.toHaveBeenCalled();
      expect(refreshTokenModel).not.toHaveBeenCalled();
    });

    it('should upgrade password rehash when rehash is needed', async () => {
      userRepository.findCredentials.mockResolvedValue(foundUser);
      passwordHasher.verify.mockResolvedValue(true);
      passwordHasher.needsRehash.mockReturnValue(true);
      passwordHasher.hash.mockResolvedValue('new-hash');

      jwtService.signAsync
        .mockResolvedValueOnce('access-token')
        .mockResolvedValueOnce('refresh-token');
      await service.login(dto);

      const spy = jest.spyOn(passwordHasher, 'hash');
      expect(spy).toHaveBeenCalledWith(dto.password);
      // expect(passwordHasher.hash).toHaveBeenCalledWith(dto.password);
      expect(userRepository.updatePasswordHash).toHaveBeenCalledWith(
        'user-1',
        'new-hash',
      );
    });
  });

  describe('refresh token', () => {
    const userId = 'user-1';
    const refreshToken = 'valid-refresh-token';

    const user = {
      id: userId,
      email: 'test@example.com',
      age: 25,
      department: Department.IT,
      isManager: false,
      name: 'test',
    };

    const storedHash = createHash('sha256').update(refreshToken).digest('hex');

    const mockRefreshRecord = {
      _id: 'refresh-id-1',
      userId,
      refreshHash: storedHash,
      revoked: false,
    };

    const mockFindOne = (record: any) => {
      refreshTokenModel.findOne.mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn<() => Promise<any>>().mockResolvedValue(record),
        }),
      });
    };

    it('should return refresh token if valid', async () => {
      mockFindOne(mockRefreshRecord);
      userRepository.findById.mockResolvedValue(user);
      jwtService.signAsync
        .mockResolvedValueOnce('new-access-token')
        .mockResolvedValueOnce('new-refresh-token');

      const result = await service.refresh(userId, refreshToken);

      expect(refreshTokenModel.findOne).toHaveBeenCalledWith({
        userId,
        revoked: false,
      });

      expect(userRepository.findById).toHaveBeenCalledWith(userId);
      expect(refreshTokenModel.findByIdAndUpdate).toHaveBeenCalledWith(
        mockRefreshRecord._id,
        { revoked: true },
        { new: true },
      );

      expect(result).toEqual({
        accessToken: 'new-access-token',
        refreshToken: 'new-refresh-token',
      });
    });

    it('should throw ForbiddenException when refresh token record is missing', async () => {
      mockFindOne(null);
      userRepository.findById.mockResolvedValue(user);

      await expect(service.refresh(userId, refreshToken)).rejects.toThrow(
        ForbiddenException,
      );

      expect(jwtService.signAsync).not.toHaveBeenCalled();
    });

    it('should throw ForbiddenException when user does not exist', async () => {
      mockFindOne(mockRefreshRecord);
      userRepository.findById.mockResolvedValue(null);

      await expect(service.refresh(userId, refreshToken)).rejects.toThrow(
        ForbiddenException,
      );

      expect(jwtService.signAsync).not.toHaveBeenCalled();
    });

    it('should revoke all refresh tokens when token hash mismatches and throw ForbiddenException', async () => {
      mockFindOne({ ...mockRefreshRecord, refreshHash: 'wrong-hash' });
      userRepository.findById.mockResolvedValue(user);

      await expect(service.refresh(userId, refreshToken)).rejects.toThrow(
        ForbiddenException,
      );

      expect(refreshTokenModel.updateMany).toHaveBeenCalledWith(
        { userId },
        { revoked: true },
      );

      expect(jwtService.signAsync).not.toHaveBeenCalled();
    });
  });

  describe('logout', () => {
    it('should revoke all refresh tokens of the user', async () => {
      const userId = 'user-1';

      refreshTokenModel.updateMany.mockResolvedValue({
        acknowledege: true,
        modifiedCount: 2,
      });

      await service.logout(userId);

      expect(refreshTokenModel.updateMany).toHaveBeenCalledWith(
        { userId },
        { revoked: true },
      );
    });
  });
});
