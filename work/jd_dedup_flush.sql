CREATE TEMP TABLE IF NOT EXISTS jd_affected_keys(job_key TEXT PRIMARY KEY);
DELETE FROM jd_affected_keys;
INSERT OR IGNORE INTO jd_affected_keys SELECT canonical_key FROM jd_groups WHERE group_key IN (SELECT group_key FROM jd_dirty);
INSERT OR IGNORE INTO jd_affected_keys SELECT job_key FROM jd_source_jobs WHERE group_key IN (SELECT group_key FROM jd_dirty);
DELETE FROM memberships WHERE job_key IN (SELECT job_key FROM jd_affected_keys);
DELETE FROM jobs WHERE job_key IN (SELECT job_key FROM jd_affected_keys);
DELETE FROM jd_aliases WHERE canonical_key IN (SELECT job_key FROM jd_affected_keys) OR source_key IN (SELECT job_key FROM jd_affected_keys);
CREATE TEMP TABLE IF NOT EXISTS jd_next_groups(group_key TEXT PRIMARY KEY,canonical_key TEXT NOT NULL);
DELETE FROM jd_next_groups;
INSERT INTO jd_next_groups
 SELECT s.group_key,COALESCE(MAX(CASE WHEN s.job_key=g.canonical_key THEN s.job_key END),MIN(s.job_key))
 FROM jd_source_jobs s LEFT JOIN jd_groups g ON s.group_key=g.group_key
 WHERE s.group_key IN (SELECT group_key FROM jd_dirty) GROUP BY s.group_key;
DELETE FROM jd_groups WHERE group_key IN (SELECT group_key FROM jd_dirty);
INSERT INTO jd_groups SELECT * FROM jd_next_groups;
INSERT INTO jd_aliases SELECT s.job_key,g.canonical_key FROM jd_source_jobs s JOIN jd_next_groups g ON s.group_key=g.group_key;
INSERT INTO jobs SELECT s.job_key,s.platform,s.job_id,s.content_hash,s.raw,s.observation,s.updated_at
 FROM jd_source_jobs s JOIN jd_next_groups g ON s.job_key=g.canonical_key;
INSERT INTO memberships SELECT m.task_id,a.canonical_key,MIN(m.source)
 FROM jd_source_memberships m JOIN jd_aliases a ON a.source_key=m.job_key
 WHERE a.canonical_key IN (SELECT canonical_key FROM jd_next_groups)
 GROUP BY m.task_id,a.canonical_key;
DELETE FROM jd_dirty;
DELETE FROM jd_affected_keys;
DELETE FROM jd_next_groups;
