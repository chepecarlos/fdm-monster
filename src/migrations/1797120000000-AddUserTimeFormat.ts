import { MigrationInterface, QueryRunner } from "typeorm";

export class AddUserTimeFormat1797120000000 implements MigrationInterface {
  name = "AddUserTimeFormat1797120000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "user" ADD COLUMN "timeFormat" varchar DEFAULT NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "user" DROP COLUMN "timeFormat"`);
  }
}
