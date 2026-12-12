import { LessThan, Repository } from "typeorm";
import { Notification, NotificationLevel } from "@/entities/notification.entity";
import { TypeormService } from "@/services/typeorm/typeorm.service";
import type { ILoggerFactory } from "@/handlers/logger-factory";
import { LoggerService } from "@/handlers/logger";
import { IO_MESSAGES, SocketIoGateway } from "@/state/socket-io.gateway";
import { NotFoundException } from "@/exceptions/runtime.exceptions";

export interface CreateNotificationDto {
  level: NotificationLevel;
  code: string;
  message: string;
  params?: Record<string, string | number | boolean | null>;
  printerId?: number | null;
  jobId?: number | null;
}

export interface NotificationDto {
  id: number;
  createdAt: Date;
  level: NotificationLevel;
  code: string;
  message: string;
  params: Record<string, string | number | boolean | null>;
  printerId: number | null;
  jobId: number | null;
  read: boolean;
}

export class NotificationService {
  /** Older notifications are deleted */
  static readonly maxAgeDays = 30;
  /** Only the newest ones are kept */
  static readonly maxCount = 500;

  private readonly logger: LoggerService;
  private readonly repository: Repository<Notification>;

  constructor(
    loggerFactory: ILoggerFactory,
    typeormService: TypeormService,
    private readonly socketIoGateway: SocketIoGateway,
  ) {
    this.logger = loggerFactory(NotificationService.name);
    this.repository = typeormService.getDataSource().getRepository(Notification);
  }

  toDto(notification: Notification): NotificationDto {
    return {
      id: notification.id,
      createdAt: notification.createdAt,
      level: notification.level,
      code: notification.code,
      message: notification.message,
      params: notification.params ?? {},
      printerId: notification.printerId,
      jobId: notification.jobId,
      read: notification.read,
    };
  }

  /** Never throws: a notification must not break what it reports on */
  async create(input: CreateNotificationDto): Promise<NotificationDto | null> {
    try {
      const saved = await this.repository.save(
        this.repository.create({
          level: input.level,
          code: input.code,
          message: input.message,
          params: input.params ?? null,
          printerId: input.printerId ?? null,
          jobId: input.jobId ?? null,
          read: false,
        }),
      );
      const dto = this.toDto(saved);
      this.socketIoGateway.send(IO_MESSAGES.Notification, dto);
      await this.prune();
      return dto;
    } catch (error) {
      this.logger.error(`Could not save notification ${input.code}: ${error}`);
      return null;
    }
  }

  async list(limit = 100): Promise<{ items: NotificationDto[]; unreadCount: number; totalCount: number }> {
    const [items, totalCount] = await this.repository.findAndCount({
      order: { createdAt: "DESC", id: "DESC" },
      take: limit,
    });
    const unreadCount = await this.repository.count({ where: { read: false } });
    return { items: items.map((n) => this.toDto(n)), unreadCount, totalCount };
  }

  async markAllRead() {
    await this.repository.update({ read: false }, { read: true });
    this.sendChanged();
  }

  async delete(id: number) {
    const result = await this.repository.delete({ id });
    if (!result.affected) {
      throw new NotFoundException(`Notification ${id} not found`);
    }
    this.sendChanged();
  }

  async deleteAll() {
    await this.repository.clear();
    this.sendChanged();
  }

  async prune() {
    const cutoff = new Date(Date.now() - NotificationService.maxAgeDays * 24 * 60 * 60 * 1000);
    await this.repository.delete({ createdAt: LessThan(cutoff) });

    const overflow = await this.repository.find({
      select: { id: true },
      order: { createdAt: "DESC", id: "DESC" },
      skip: NotificationService.maxCount,
    });
    if (overflow.length) {
      await this.repository.delete(overflow.map((n) => n.id));
    }
  }

  /** Other browsers reload the list (read or deleted elsewhere) */
  private sendChanged() {
    this.socketIoGateway.send(IO_MESSAGES.NotificationsChanged, {});
  }
}
