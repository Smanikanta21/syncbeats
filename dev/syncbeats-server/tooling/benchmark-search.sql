-- Run only on a freshly migrated local benchmark database.
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'syncbeats_search_test' THEN
    RAISE EXCEPTION 'Requires the syncbeats_search_test fixture database';
  END IF;
END $$;
INSERT INTO songs(id, title, artist, youtube_id, updated_at)
SELECT i::text, 'Song ' || md5(i::text), 'Artist ' || (i % 4000), lpad(i::text, 11, '0'), now()
FROM generate_series(1, 100000) i;
INSERT INTO users(id, name, email, updated_at)
VALUES ('audit', 'Audit', 'audit@example.test', now());
INSERT INTO playlists(id, user_id, name, description, updated_at)
SELECT i::text, 'audit', (CASE WHEN i <= 8 THEN 'BenchmarkSet ' ELSE 'Mix ' END) || i,
       'Playlist ' || md5(i::text), now()
FROM generate_series(1, 10000) i;
INSERT INTO playlist_tracks(id, playlist_id, title, position)
SELECT i::text, (1 + (i % 8))::text, 'Song ' || i, i FROM generate_series(1, 8000) i;
COMMIT;
ANALYZE songs, playlists, playlist_tracks;
