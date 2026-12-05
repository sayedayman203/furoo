import { Module } from '@nestjs/common';
import { FileStorage, LocalFileStorage } from './file-storage';

/** Binds the storage driver. Swap `useClass` for an S3 driver in production. */
@Module({
  providers: [{ provide: FileStorage, useClass: LocalFileStorage }],
  exports: [FileStorage],
})
export class StorageModule {}
