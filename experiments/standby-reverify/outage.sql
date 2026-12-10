ALTER SUBSCRIPTION stb_sub2 CONNECTION 'host=db.doesnotexist-stb.supabase.co port=5432 user=postgres password=x dbname=postgres sslmode=require';
DROP SUBSCRIPTION stb_sub2;
