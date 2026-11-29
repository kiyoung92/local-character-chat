-- 0002_character_versions_guard: character_versions 불변성을 DB에서 강제한다.
-- - UPDATE는 항상 거부한다.
-- - DELETE는 소유 캐릭터가 더 이상 없을 때(캐릭터 삭제 cascade 중)만 허용한다.
--   버전 단독 삭제는 그 버전에 고정된 채팅 세션/메시지를 cascade로 지우므로 막는다.
-- - 세션의 search_path와 무관하게 동작하도록 모든 이름을 public으로 한정하고 함수의 search_path를 고정한다.
CREATE FUNCTION public.character_versions_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'character_versions rows are immutable' USING ERRCODE = '23000';
  END IF;
  IF EXISTS (SELECT 1 FROM public.characters WHERE id = OLD.character_id) THEN
    RAISE EXCEPTION 'character_versions rows are deleted only with their character' USING ERRCODE = '23000';
  END IF;
  RETURN OLD;
END $$;--> statement-breakpoint
CREATE TRIGGER character_versions_guard BEFORE UPDATE OR DELETE ON public.character_versions
  FOR EACH ROW EXECUTE FUNCTION public.character_versions_guard();
