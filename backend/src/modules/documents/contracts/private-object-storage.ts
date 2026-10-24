export interface PrivateObjectStorage {
  stage(uploadId: string, bytes: Buffer): Promise<void>;
  commit(uploadId: string, storageKey: string, expectedChecksum: string): Promise<void>;
  read(storageKey: string): Promise<Buffer>;
  exists(storageKey: string): Promise<boolean>;
  discardStage(uploadId: string): Promise<void>;
}
