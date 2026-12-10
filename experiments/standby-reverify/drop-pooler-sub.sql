ALTER SUBSCRIPTION stb_sub_pooler DISABLE;
ALTER SUBSCRIPTION stb_sub_pooler SET (slot_name = NONE);
DROP SUBSCRIPTION stb_sub_pooler;
