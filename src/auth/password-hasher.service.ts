import { Injectable, OnModuleInit } from '@nestjs/common';
import * as bcrypt from 'bcrypt';

@Injectable()
export class PasswordHasher implements OnModuleInit {
  private readonly rounds = 12;
  private dummyHash!: string;

  // Tạo 1 hash giả cùng cost, dùng để chống timing attack khi email không tồn tại
  // Luôn chạy verify
  async onModuleInit() {
    this.dummyHash = await bcrypt.hash('dummy-password', this.rounds);
  }

  hash(plain: string): Promise<string> {
    return bcrypt.hash(plain, this.rounds);
  }

  async verify(plain: string, hash?: string | null): Promise<boolean> {
    // Luôn chạy compare để thời gian phản hồi không đổi dù user có tồn tại hay không
    const ok = await bcrypt.compare(plain, hash ?? this.dummyHash);
    return ok && !!hash;
  }

  needsRehash(hash: string): boolean {
    try {
      return bcrypt.getRounds(hash) < this.rounds;
    } catch {
      return true; // hash sai định dạng => nên hash lại
    }
  }
}
