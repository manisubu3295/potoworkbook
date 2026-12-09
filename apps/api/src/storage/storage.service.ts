import { CreateBucketCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Global, Injectable, Module } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { config } from '../common/config';

export const sha256 = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');

/**
 * File storage. `s3` driver for MinIO / AWS S3 (ap-south-1, Mumbai), `local` driver for dev.
 * Objects are write-once: originals are never overwritten (keys include a content hash).
 */
@Injectable()
export class StorageService {
  private s3?: S3Client;
  private bucketReady = false;

  constructor(private jwt: JwtService) {
    if (config.storage.driver === 's3') {
      this.s3 = new S3Client({
        endpoint: config.storage.endpoint,
        region: config.storage.region,
        forcePathStyle: config.storage.forcePathStyle,
        credentials: { accessKeyId: config.storage.accessKey, secretAccessKey: config.storage.secretKey },
      });
    }
  }

  private localPath(key: string) {
    const safe = key.replace(/\.\./g, '').replace(/^\/+/, '');
    return path.resolve(config.storage.localDir, safe);
  }

  private async ensureBucket() {
    if (!this.s3 || this.bucketReady) return;
    try {
      await this.s3.send(new HeadBucketCommand({ Bucket: config.storage.bucket }));
    } catch {
      await this.s3.send(new CreateBucketCommand({ Bucket: config.storage.bucket }));
    }
    this.bucketReady = true;
  }

  async put(key: string, body: Buffer, contentType: string) {
    if (this.s3) {
      await this.ensureBucket();
      await this.s3.send(
        new PutObjectCommand({ Bucket: config.storage.bucket, Key: key, Body: body, ContentType: contentType, ServerSideEncryption: config.storage.endpoint ? undefined : 'AES256' }),
      );
      return;
    }
    const p = this.localPath(key);
    await fs.mkdir(path.dirname(p), { recursive: true });
    try {
      await fs.writeFile(p, body, { flag: 'wx' }); // write-once
    } catch (e: any) {
      if (e.code !== 'EEXIST') throw e;
    }
  }

  async get(key: string): Promise<Buffer> {
    if (this.s3) {
      const r = await this.s3.send(new GetObjectCommand({ Bucket: config.storage.bucket, Key: key }));
      return Buffer.from(await r.Body!.transformToByteArray());
    }
    return fs.readFile(this.localPath(key));
  }

  /** Short-lived URL. S3: presigned. Local: API route with a signed token. */
  async signedUrl(key: string, filename?: string, ttl = config.storage.signedUrlTtl): Promise<string> {
    if (this.s3) {
      return getSignedUrl(
        this.s3,
        new GetObjectCommand({
          Bucket: config.storage.bucket,
          Key: key,
          ResponseContentDisposition: filename ? `inline; filename="${encodeURIComponent(filename)}"` : undefined,
        }),
        { expiresIn: ttl },
      );
    }
    const token = await this.jwt.signAsync({ k: key, f: filename, t: 'file' }, { expiresIn: ttl });
    return `${config.apiPublicUrl}/files/signed/${token}`;
  }
}

@Global()
@Module({ providers: [StorageService], exports: [StorageService] })
export class StorageModule {}
