alter publication stb_pub drop table storage.objects, storage.buckets;
create table public.seq_probe (id bigint generated always as identity primary key, v text);
alter publication stb_pub add table public.seq_probe;
