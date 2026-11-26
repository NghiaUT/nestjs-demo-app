import { config } from 'dotenv';
import { DataSource } from 'typeorm';
import { SnakeNamingStrategy } from 'typeorm-naming-strategy';
import configuration from '../config/configuration.js';

config({
  path: process.env.NODE_ENV?.trim() === 'test' ? '.env.test.local' : '.env',
});

export default new DataSource({
  type: 'postgres',
  host: configuration().database.host,
  port: configuration().database.port,
  username: configuration().database.user,
  password: configuration().database.password,
  database: configuration().database.name,
  namingStrategy: new SnakeNamingStrategy(),
  uuidExtension: 'pgcrypto',
  entities: ['src/**/*.entity.ts'],
  migrations: ['src/database/migrations/*.ts'],
});
