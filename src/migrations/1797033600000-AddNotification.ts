import { MigrationInterface, QueryRunner } from "typeorm";

export class AddNotification1797033600000 implements MigrationInterface {
  name = "AddNotification1797033600000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "notification"
      (
        "id"        integer PRIMARY KEY AUTOINCREMENT NOT NULL,
        "createdAt" datetime                          NOT NULL DEFAULT (datetime('now')),
        "level"     varchar                           NOT NULL,
        "code"      varchar                           NOT NULL,
        "message"   varchar                           NOT NULL,
        "params"    text,
        "printerId" integer,
        "jobId"     integer,
        "read"      boolean                           NOT NULL DEFAULT (0)
      )
    `);
    await queryRunner.query(`CREATE INDEX "IDX_notification_createdAt" ON "notification" ("createdAt")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_notification_createdAt"`);
    await queryRunner.query(`DROP TABLE "notification"`);
  }
}
