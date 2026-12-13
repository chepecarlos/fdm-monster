import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from "typeorm";

export type NotificationLevel = "error" | "warning" | "info";

/**
 * A message for the notification center (bell in the top bar): things that happened while nobody was looking, like
 * a print submission that failed in the background. Shared by every user, kept until deleted (or pruned).
 */
@Entity()
export class Notification {
  @PrimaryGeneratedColumn()
  id: number;

  @CreateDateColumn({ type: "datetime" })
  createdAt: Date;

  @Column({ type: "varchar" })
  level: NotificationLevel;

  /** What happened ("submitFailed", ...), the client translates it with `params` */
  @Column({ type: "varchar" })
  code: string;

  /** English text, for clients that do not know the code */
  @Column({ type: "varchar" })
  message: string;

  @Column({ type: "simple-json", nullable: true })
  params: Record<string, string | number | boolean | null> | null;

  /** No foreign keys: the notification stays when the printer or job is deleted */
  @Column({ type: "integer", nullable: true })
  printerId: number | null;

  @Column({ type: "integer", nullable: true })
  jobId: number | null;

  @Column({ type: "boolean", default: false })
  read: boolean;
}
