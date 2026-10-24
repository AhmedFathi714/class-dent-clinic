import { createHash } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { PrivateObjectStorage } from "../contracts/private-object-storage";

const SAFE_KEY = /^[0-9a-f]{2}\/[0-9a-f-]{36}$/;
const SAFE_ID = /^[0-9a-f-]{36}$/;

export class LocalPrivateObjectStorage implements PrivateObjectStorage {
  private readonly stagingRoot: string;
  private readonly objectRoot: string;

  constructor(private readonly root: string) {
    this.stagingRoot = path.join(root, "staging");
    this.objectRoot = path.join(root, "objects");
  }

  async stage(uploadId: string, bytes: Buffer) {
    this.assertUploadId(uploadId);
    await mkdir(this.stagingRoot, { recursive: true, mode: 0o700 });
    const target = path.join(this.stagingRoot, uploadId);
    const handle = await open(target, "wx", 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  async commit(uploadId: string, storageKey: string, expectedChecksum: string) {
    this.assertUploadId(uploadId);
    const target = this.objectPath(storageKey);
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    try {
      await rename(path.join(this.stagingRoot, uploadId), target);
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== "EEXIST" ||
        !(await this.exists(storageKey))
      )
        throw error;
    }
    const bytes = await readFile(target);
    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (checksum !== expectedChecksum)
      throw new Error("PRIVATE_STORAGE_CHECKSUM_MISMATCH");
  }

  async read(storageKey: string) {
    return readFile(this.objectPath(storageKey));
  }
  async exists(storageKey: string) {
    try {
      return (await stat(this.objectPath(storageKey))).isFile();
    } catch {
      return false;
    }
  }
  async discardStage(uploadId: string) {
    this.assertUploadId(uploadId);
    await rm(path.join(this.stagingRoot, uploadId), { force: true });
  }

  private objectPath(storageKey: string) {
    if (!SAFE_KEY.test(storageKey))
      throw new Error("PRIVATE_STORAGE_INVALID_KEY");
    return path.join(this.objectRoot, storageKey);
  }
  private assertUploadId(uploadId: string) {
    if (!SAFE_ID.test(uploadId))
      throw new Error("PRIVATE_STORAGE_INVALID_UPLOAD_ID");
  }
}
