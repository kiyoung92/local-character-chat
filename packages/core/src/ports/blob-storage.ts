import type { BlobSha256, BlobVariant, Result } from '@lcc/shared';

import type { PortError } from './errors.js';

// 내용 주소 blob 저장소 포트 (로컬: data/blobs, 프로덕션: S3/MinIO + CDN)

export interface StoredBlob {
  readonly sha256: BlobSha256;
  readonly mime: string;
  readonly byteSize: number;
  readonly width: number | null;
  readonly height: number | null;
  // false면 같은 내용이 이미 있어 새로 쓰지 않았다
  readonly created: boolean;
}

export interface BlobReadHandle {
  readonly mime: string;
  readonly byteSize: number;
  readonly body: AsyncIterable<Uint8Array>;
}

export interface BlobTooLargeError {
  readonly kind: 'too_large';
  readonly message: string;
  readonly maxBytes: number;
}

// 매직 바이트/디코딩 검사 실패
export interface BlobUnsupportedTypeError {
  readonly kind: 'unsupported_type';
  readonly message: string;
}

export type BlobError = PortError | BlobTooLargeError | BlobUnsupportedTypeError;

export interface BlobPutOptions {
  readonly mime: string;
  readonly signal: AbortSignal;
}

export interface BlobStorage {
  put(bytes: Uint8Array, options: BlobPutOptions): Promise<Result<StoredBlob, BlobError>>;
  open(sha256: BlobSha256, variant: BlobVariant, signal: AbortSignal): Promise<Result<BlobReadHandle, BlobError>>;
  exists(sha256: BlobSha256, signal: AbortSignal): Promise<Result<boolean, BlobError>>;
  delete(sha256: BlobSha256, signal: AbortSignal): Promise<Result<void, BlobError>>;
}
