import { MigrationInterface, QueryRunner } from "typeorm";

export class AddFilamentSettings1796947200000 implements MigrationInterface {
  name = "AddFilamentSettings1796947200000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    // The defaults are filled in by migrateSettingsRuntime when the settings are loaded
    await queryRunner.query(`ALTER TABLE "settings" ADD COLUMN "filament" text NOT NULL DEFAULT ('{}')`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "settings" DROP COLUMN "filament"`);
  }
}
