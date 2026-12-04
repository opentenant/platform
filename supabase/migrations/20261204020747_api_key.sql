CREATE SCHEMA IF NOT EXISTS apikey;
SET search_path TO apikey, public;

CREATE TABLE apikey.apikey (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(), 
  "title" character varying NOT NULL, 
  "apikey" character varying(200) NOT NULL, 
  "user_id" uuid NOT NULL, 
  "data" text NOT NULL, 
  "date" TIMESTAMP NOT NULL, 
  CONSTRAINT "UQ_3105fa6c448e8846c395244f438" UNIQUE ("apikey"), 
  CONSTRAINT "PK_b1bd840641b8acbaad89c3d8d11" PRIMARY KEY ("id")
);

CREATE INDEX "apikey_apikey" ON apikey.apikey (apikey);

CREATE INDEX "apikey_user_id" ON apikey.apikey (user_id);