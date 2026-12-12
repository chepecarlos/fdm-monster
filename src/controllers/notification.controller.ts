import { before, DELETE, GET, POST, route } from "awilix-express";
import { AppConstants } from "@/server.constants";
import type { Request, Response } from "express";
import { authorizeRoles, authenticate } from "@/middleware/authenticate";
import { ROLES } from "@/constants/authorization.constants";
import { ParamId } from "@/middleware/param-converter.middleware";
import { NotificationService } from "@/services/orm/notification.service";
import { validateInput } from "@/handlers/validators";
import { z } from "zod";

const listNotificationsSchema = z.object({
  limit: z.coerce.number().int().min(1).max(NotificationService.maxCount).optional(),
});

@route(AppConstants.apiRoute + "/notifications")
@before([authenticate(), authorizeRoles([ROLES.ADMIN, ROLES.OPERATOR])])
export class NotificationController {
  constructor(private readonly notificationService: NotificationService) {}

  @GET()
  @route("/")
  async list(req: Request, res: Response) {
    const { limit } = await validateInput(req.query, listNotificationsSchema);
    res.send(await this.notificationService.list(limit));
  }

  @POST()
  @route("/read-all")
  async markAllRead(req: Request, res: Response) {
    await this.notificationService.markAllRead();
    res.send({});
  }

  @DELETE()
  @route("/")
  async deleteAll(req: Request, res: Response) {
    await this.notificationService.deleteAll();
    res.send({});
  }

  @DELETE()
  @route("/:id")
  @before([ParamId("id")])
  async delete(req: Request, res: Response) {
    await this.notificationService.delete(req.local.id);
    res.send({});
  }
}
