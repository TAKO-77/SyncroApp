-- Reminders can repeat every few hours, day and night, up to the final day. `every_hours` is only read when
-- `frequency` is 'hourly'; the default keeps rows written by older versions valid.

alter table public.reminders add column every_hours integer not null default 0 check (every_hours between 0 and 23);
alter table public.reminders drop constraint reminders_frequency_check;
alter table public.reminders add constraint reminders_frequency_check check (frequency in ('none', 'hourly', 'daily', 'weekly'));
alter table public.reminders add constraint reminders_hourly_check check (frequency <> 'hourly' or every_hours >= 1);
