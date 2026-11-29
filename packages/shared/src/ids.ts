import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';

// 브랜드 타입 ID. 서로 다른 엔티티의 ID를 섞어 쓰면 컴파일 에러가 나도록 한다.
// 모든 ID는 zod 스키마로 파싱해서만 만들 수 있다 (단언 금지).

// --- UUID 기반 ID ---
export const UserIdSchema = z.uuid().brand<'UserId'>();
export type UserId = z.infer<typeof UserIdSchema>;

export const PersonaIdSchema = z.uuid().brand<'PersonaId'>();
export type PersonaId = z.infer<typeof PersonaIdSchema>;

export const CharacterIdSchema = z.uuid().brand<'CharacterId'>();
export type CharacterId = z.infer<typeof CharacterIdSchema>;

export const CharacterVersionIdSchema = z.uuid().brand<'CharacterVersionId'>();
export type CharacterVersionId = z.infer<typeof CharacterVersionIdSchema>;

export const TagIdSchema = z.uuid().brand<'TagId'>();
export type TagId = z.infer<typeof TagIdSchema>;

export const LorebookEntryIdSchema = z.uuid().brand<'LorebookEntryId'>();
export type LorebookEntryId = z.infer<typeof LorebookEntryIdSchema>;

export const SessionIdSchema = z.uuid().brand<'SessionId'>();
export type SessionId = z.infer<typeof SessionIdSchema>;

// 메시지 ID는 애플리케이션이 UUIDv7로 발급하지만, 저장된 값을 읽을 때는 형식만 검증한다
export const MessageIdSchema = z.uuid().brand<'MessageId'>();
export type MessageId = z.infer<typeof MessageIdSchema>;

// 새 메시지 ID 발급 (UUIDv7: 시간 순 정렬 가능, messages.id에는 DB 기본값이 없다)
export function newMessageId(): MessageId {
  return MessageIdSchema.parse(uuidv7());
}

// 스트리밍 생성 작업 ID (POST /api/sessions/:id/messages 응답의 generationId)
export const GenerationIdSchema = z.uuid().brand<'GenerationId'>();
export type GenerationId = z.infer<typeof GenerationIdSchema>;

export const SummaryIdSchema = z.uuid().brand<'SummaryId'>();
export type SummaryId = z.infer<typeof SummaryIdSchema>;

export const FactIdSchema = z.uuid().brand<'FactId'>();
export type FactId = z.infer<typeof FactIdSchema>;

export const NoteIdSchema = z.uuid().brand<'NoteId'>();
export type NoteId = z.infer<typeof NoteIdSchema>;

export const DeadLetterIdSchema = z.uuid().brand<'DeadLetterId'>();
export type DeadLetterId = z.infer<typeof DeadLetterIdSchema>;

export const LlmCallIdSchema = z.uuid().brand<'LlmCallId'>();
export type LlmCallId = z.infer<typeof LlmCallIdSchema>;

export const AssetIdSchema = z.uuid().brand<'AssetId'>();
export type AssetId = z.infer<typeof AssetIdSchema>;

export const ImageGenerationIdSchema = z.uuid().brand<'ImageGenerationId'>();
export type ImageGenerationId = z.infer<typeof ImageGenerationIdSchema>;

export const ImportIdSchema = z.uuid().brand<'ImportId'>();
export type ImportId = z.infer<typeof ImportIdSchema>;

// 이벤트 ID는 시간 순 정렬이 가능한 UUIDv7만 허용한다
export const EventIdSchema = z.uuid({ version: 'v7' }).brand<'EventId'>();
export type EventId = z.infer<typeof EventIdSchema>;

// --- UUID 이외 형식 ---
const SHA256_HEX = /^[0-9a-f]{64}$/;

// 기억 청크 ID = hash(session_id, start_msg, end_msg, embed_model_version) 의 64자리 hex
export const ChunkIdSchema = z.string().regex(SHA256_HEX).brand<'ChunkId'>();
export type ChunkId = z.infer<typeof ChunkIdSchema>;

// 내용 주소 blob의 sha256 (소문자 64자리 hex)
export const BlobSha256Schema = z.string().regex(SHA256_HEX).brand<'BlobSha256'>();
export type BlobSha256 = z.infer<typeof BlobSha256Schema>;

// config/models.yaml 프로필 ID (예: qwen3-8b, exaone-3.5-7.8b)
export const MODEL_PROFILE_ID_PATTERN = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;
export const ModelProfileIdSchema = z.string().min(1).max(64).regex(MODEL_PROFILE_ID_PATTERN).brand<'ModelProfileId'>();
export type ModelProfileId = z.infer<typeof ModelProfileIdSchema>;

// 고정 local 사용자. zod v4 z.uuid()는 RFC 형식(version/variant 니블)을 검사하므로 v4 형식으로 둔다.
export const LOCAL_USER_ID: UserId = UserIdSchema.parse('00000000-0000-4000-8000-000000000001');
