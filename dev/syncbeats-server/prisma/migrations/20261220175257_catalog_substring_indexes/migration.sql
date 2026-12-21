-- Substring ILIKE searches on the shared catalog and saved playlists.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- CreateIndex
CREATE INDEX "playlists_name_trgm_idx" ON "playlists" USING GIN ("name" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "playlists_description_trgm_idx" ON "playlists" USING GIN ("description" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "songs_title_trgm_idx" ON "songs" USING GIN ("title" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "songs_artist_trgm_idx" ON "songs" USING GIN ("artist" gin_trgm_ops);
