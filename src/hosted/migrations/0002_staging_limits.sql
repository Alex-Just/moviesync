ALTER TABLE uploads ADD COLUMN staged_recommendations INTEGER NOT NULL DEFAULT 0;
ALTER TABLE uploads ADD COLUMN staged_ratings INTEGER NOT NULL DEFAULT 0;
ALTER TABLE uploads ADD COLUMN staged_skips INTEGER NOT NULL DEFAULT 0;
ALTER TABLE uploads ADD COLUMN staged_bytes INTEGER NOT NULL DEFAULT 0;

CREATE INDEX idx_uploads_staging_created
  ON uploads(committed_at, created_at);

CREATE TRIGGER trg_user_recommendations_staging_open
BEFORE INSERT ON user_recommendations
FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1 FROM uploads
  WHERE user_id = NEW.user_id
    AND upload_id = NEW.upload_id
    AND committed_at IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'UPLOAD_NOT_STAGING');
END;

CREATE TRIGGER trg_user_recommendations_staging_limit
BEFORE INSERT ON user_recommendations
FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM uploads
  WHERE user_id = NEW.user_id
    AND upload_id = NEW.upload_id
    AND committed_at IS NULL
)
AND NOT EXISTS (
  SELECT 1 FROM user_recommendations
  WHERE user_id = NEW.user_id
    AND upload_id = NEW.upload_id
    AND title_id = NEW.title_id
)
AND (
  SELECT staged_recommendations FROM uploads
  WHERE user_id = NEW.user_id AND upload_id = NEW.upload_id
) >= (
  SELECT expected_recommendations FROM uploads
  WHERE user_id = NEW.user_id AND upload_id = NEW.upload_id
)
BEGIN
  SELECT RAISE(ABORT, 'STAGING_LIMIT_EXCEEDED');
END;

CREATE TRIGGER trg_user_recommendations_staging_count
AFTER INSERT ON user_recommendations
FOR EACH ROW
BEGIN
  UPDATE uploads
  SET staged_recommendations = staged_recommendations + 1
  WHERE user_id = NEW.user_id AND upload_id = NEW.upload_id;
END;

CREATE TRIGGER trg_user_ratings_staging_open
BEFORE INSERT ON user_ratings
FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1 FROM uploads
  WHERE user_id = NEW.user_id
    AND upload_id = NEW.upload_id
    AND committed_at IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'UPLOAD_NOT_STAGING');
END;

CREATE TRIGGER trg_user_ratings_staging_limit
BEFORE INSERT ON user_ratings
FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM uploads
  WHERE user_id = NEW.user_id
    AND upload_id = NEW.upload_id
    AND committed_at IS NULL
)
AND NOT EXISTS (
  SELECT 1 FROM user_ratings
  WHERE user_id = NEW.user_id
    AND upload_id = NEW.upload_id
    AND title_id = NEW.title_id
    AND site = NEW.site
)
AND (
  SELECT staged_ratings FROM uploads
  WHERE user_id = NEW.user_id AND upload_id = NEW.upload_id
) >= (
  SELECT expected_ratings FROM uploads
  WHERE user_id = NEW.user_id AND upload_id = NEW.upload_id
)
BEGIN
  SELECT RAISE(ABORT, 'STAGING_LIMIT_EXCEEDED');
END;

CREATE TRIGGER trg_user_ratings_staging_count
AFTER INSERT ON user_ratings
FOR EACH ROW
BEGIN
  UPDATE uploads
  SET staged_ratings = staged_ratings + 1
  WHERE user_id = NEW.user_id AND upload_id = NEW.upload_id;
END;

CREATE TRIGGER trg_upload_skips_staging_open
BEFORE INSERT ON upload_skips
FOR EACH ROW
WHEN NOT EXISTS (
  SELECT 1 FROM uploads
  WHERE user_id = NEW.user_id
    AND upload_id = NEW.upload_id
    AND committed_at IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'UPLOAD_NOT_STAGING');
END;

CREATE TRIGGER trg_upload_skips_staging_limit
BEFORE INSERT ON upload_skips
FOR EACH ROW
WHEN EXISTS (
  SELECT 1 FROM uploads
  WHERE user_id = NEW.user_id
    AND upload_id = NEW.upload_id
    AND committed_at IS NULL
)
AND NOT EXISTS (
  SELECT 1 FROM upload_skips
  WHERE user_id = NEW.user_id
    AND upload_id = NEW.upload_id
    AND title_id = NEW.title_id
)
AND (
  SELECT staged_skips FROM uploads
  WHERE user_id = NEW.user_id AND upload_id = NEW.upload_id
) >= (
  SELECT expected_skips FROM uploads
  WHERE user_id = NEW.user_id AND upload_id = NEW.upload_id
)
BEGIN
  SELECT RAISE(ABORT, 'STAGING_LIMIT_EXCEEDED');
END;

CREATE TRIGGER trg_upload_skips_staging_count
AFTER INSERT ON upload_skips
FOR EACH ROW
BEGIN
  UPDATE uploads
  SET staged_skips = staged_skips + 1
  WHERE user_id = NEW.user_id AND upload_id = NEW.upload_id;
END;
