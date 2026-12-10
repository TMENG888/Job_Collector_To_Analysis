CREATE TABLE IF NOT EXISTS jd_source_jobs(
 job_key TEXT PRIMARY KEY,platform TEXT NOT NULL,job_id TEXT NOT NULL,
 content_hash TEXT NOT NULL,raw TEXT NOT NULL,observation TEXT NOT NULL,updated_at TEXT NOT NULL,
 group_key TEXT NOT NULL,UNIQUE(platform,job_id));
CREATE INDEX IF NOT EXISTS jd_source_group ON jd_source_jobs(group_key,job_key);
CREATE INDEX IF NOT EXISTS jd_source_id ON jd_source_jobs(job_id);
CREATE TABLE IF NOT EXISTS jd_source_memberships(task_id TEXT,job_key TEXT,source TEXT NOT NULL,PRIMARY KEY(task_id,job_key));
CREATE INDEX IF NOT EXISTS jd_source_membership_job ON jd_source_memberships(job_key);
CREATE TABLE IF NOT EXISTS jd_groups(group_key TEXT PRIMARY KEY,canonical_key TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS jd_aliases(source_key TEXT PRIMARY KEY,canonical_key TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS jd_alias_canonical ON jd_aliases(canonical_key);
CREATE TABLE IF NOT EXISTS jd_dirty(group_key TEXT PRIMARY KEY);
CREATE TRIGGER IF NOT EXISTS jd_source_insert AFTER INSERT ON jd_source_jobs BEGIN
 INSERT INTO jd_dirty VALUES(NEW.group_key) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER IF NOT EXISTS jd_source_update AFTER UPDATE ON jd_source_jobs BEGIN
 INSERT INTO jd_dirty VALUES(OLD.group_key) ON CONFLICT DO NOTHING;
 INSERT INTO jd_dirty VALUES(NEW.group_key) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER IF NOT EXISTS jd_source_delete AFTER DELETE ON jd_source_jobs BEGIN
 INSERT INTO jd_dirty VALUES(OLD.group_key) ON CONFLICT DO NOTHING;
 DELETE FROM jd_source_memberships WHERE job_key=OLD.job_key;
END;
CREATE TRIGGER IF NOT EXISTS jd_membership_insert AFTER INSERT ON jd_source_memberships BEGIN
 INSERT INTO jd_dirty SELECT group_key FROM jd_source_jobs WHERE job_key=NEW.job_key ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER IF NOT EXISTS jd_membership_update AFTER UPDATE ON jd_source_memberships BEGIN
 INSERT INTO jd_dirty SELECT group_key FROM jd_source_jobs WHERE job_key IN (OLD.job_key,NEW.job_key) ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER IF NOT EXISTS jd_membership_delete AFTER DELETE ON jd_source_memberships BEGIN
 INSERT INTO jd_dirty SELECT group_key FROM jd_source_jobs WHERE job_key=OLD.job_key ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER IF NOT EXISTS jd_guard_insert BEFORE INSERT ON jobs
 WHEN (SELECT value FROM metadata WHERE key='jd_exact_dedup')='v1'
 AND NOT EXISTS(SELECT 1 FROM jd_groups g JOIN jd_source_jobs s ON s.job_key=g.canonical_key WHERE s.job_key=NEW.job_key AND s.raw=NEW.raw AND s.content_hash=NEW.content_hash)
 BEGIN SELECT RAISE(ABORT,'Write original records through jd_source_jobs before dedup projection'); END;
CREATE TRIGGER IF NOT EXISTS jd_guard_update BEFORE UPDATE ON jobs
 WHEN (SELECT value FROM metadata WHERE key='jd_exact_dedup')='v1'
 AND NOT EXISTS(SELECT 1 FROM jd_groups g JOIN jd_source_jobs s ON s.job_key=g.canonical_key WHERE s.job_key=NEW.job_key AND s.raw=NEW.raw AND s.content_hash=NEW.content_hash)
 BEGIN SELECT RAISE(ABORT,'Write original records through jd_source_jobs before dedup projection'); END;
