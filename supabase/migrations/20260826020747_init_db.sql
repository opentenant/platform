-- Always-available extensions
CREATE EXTENSION IF NOT EXISTS pgmq CASCADE;

CREATE SCHEMA IF NOT EXISTS tf;
SET search_path TO tf, public;

CREATE TABLE tf.log_piece (
  id        uuid NOT NULL DEFAULT gen_random_uuid(),
  date      TIMESTAMP NOT NULL,
  logs      character varying NOT NULL,
  tf        uuid NOT NULL,
  user_id   uuid NOT NULL,
  CONSTRAINT "PK_78574b2254e7b99ce0771a70009" PRIMARY KEY (id)
);
CREATE INDEX "IDX_32565a216e335ed743410fa770" ON tf.log_piece (date);
CREATE INDEX "IDX_33ffe08322582439ec109ad3c1" ON tf.log_piece (tf);
CREATE INDEX "IDX_1328cc0f4c80cc998ab96c7383" ON tf.log_piece (user_id);

CREATE TABLE tf.tf (
  id        uuid NOT NULL DEFAULT gen_random_uuid(),
  title     character varying NOT NULL,
  project   character varying,                
  cluster   character varying NOT NULL,
  status    character varying NOT NULL,
  public    boolean NOT NULL,
  user_id   uuid NOT NULL,
  progress  integer NOT NULL,
  data      text NOT NULL,
  result    text NOT NULL,
  date      TIMESTAMP NOT NULL DEFAULT now(),
  CONSTRAINT "PK_ca7fc35bdf60b33c9778f5e7c85" PRIMARY KEY (id)
);
CREATE INDEX "IDX_tf_project" ON tf.tf (project);
CREATE INDEX "IDX_e320d150d8f0119e9dda0167a9" ON tf.tf (cluster);
CREATE INDEX "IDX_094c1eb759b086be91b6656883" ON tf.tf (public);
CREATE INDEX "IDX_1640c5627c5d3141a6eb5caa40" ON tf.tf (user_id);
CREATE INDEX "IDX_58c6b1221195ef87c2c4d62c84" ON tf.tf (date);

-- PGMQ queues
SELECT pgmq.create('task');
SELECT pgmq.create('tf');
SELECT pgmq.create('logs');