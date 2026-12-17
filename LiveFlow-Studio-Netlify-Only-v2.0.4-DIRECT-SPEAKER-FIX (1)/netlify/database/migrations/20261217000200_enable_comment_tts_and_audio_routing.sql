-- v2.0.2: make comment reading work out of the box for existing workspaces.
-- Users can still turn it off later in the Voice & TTS settings.
UPDATE workspaces
SET settings = COALESCE(settings, '{}'::jsonb)
  || jsonb_build_object('readComments', true, 'audioOutput', 'dashboard');
