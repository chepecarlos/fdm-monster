import { MigrationInterface, QueryRunner } from "typeorm";

export class AddPrinterModel1797206400000 implements MigrationInterface {
  name = "AddPrinterModel1797206400000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "printer" ADD COLUMN "printerModel" varchar DEFAULT NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "printer" DROP COLUMN "printerModel"`);
  }
}
