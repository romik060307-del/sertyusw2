CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username VARCHAR(24) NOT NULL,
  username_key VARCHAR(24) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS workspaces (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  profile JSONB NOT NULL DEFAULT '{"username":""}'::jsonb,
  settings JSONB NOT NULL DEFAULT '{"ttsEnabled":true,"readComments":false,"readGiftMessages":true,"voiceName":"","speechRate":1,"speechVolume":0.9,"alertDuration":6}'::jsonb,
  goals JSONB NOT NULL DEFAULT '{"likes":{"label":"Target Like","target":1000,"enabled":true},"coins":{"label":"Target Gift","target":1000,"enabled":true},"follows":{"label":"Target Follower","target":100,"enabled":true}}'::jsonb,
  actions JSONB NOT NULL DEFAULT '[]'::jsonb,
  counters JSONB NOT NULL DEFAULT '{"likes":0,"coins":0,"follows":0,"shares":0,"comments":0}'::jsonb,
  overlay_key TEXT NOT NULL UNIQUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sound_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  data BYTEA NOT NULL,
  size INTEGER NOT NULL CHECK (size >= 0 AND size <= 3145728),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS sound_assets_user_created_idx ON sound_assets(user_id, created_at DESC);
