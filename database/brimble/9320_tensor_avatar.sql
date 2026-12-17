-- The face a person chose for Tensor (the web's avatar maker): {"person","tone","background"} as
-- JSON text. Null is Tensor's own robot face.
alter table public.user_profiles
  add column if not exists tensor_avatar text;

comment on column public.user_profiles.tensor_avatar is
  'Tensor''s face for this person, JSON {person, tone, background} from the avatar maker; null means the robot.';

notify pgrst, 'reload schema';
