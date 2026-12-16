-- The voice a person chose for Tensor to speak in (lib/tensor-voices.ts), by its key: "river",
-- "ify"... Null is the default voice. Kept as a key, not an ElevenLabs id, so a voice can be
-- swapped for another without touching anyone's choice.
alter table public.user_profiles
  add column if not exists tensor_voice text;

comment on column public.user_profiles.tensor_voice is
  'Tensor''s voice for this person, a key from lib/tensor-voices.ts; null means the default.';
