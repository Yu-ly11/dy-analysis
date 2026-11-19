import type { ApplicationServices } from "../../modules/services.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { StoragePort } from "../../../contracts/storage.ts";
export interface HttpRequest {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  pathname: string;
  method: string;
}
export interface RouteContext<
  Keys extends keyof StoragePort = keyof StoragePort,
> {
  store: Pick<StoragePort, Keys>;
  port: number;
  subscribers: Set<ServerResponse>;
  services: ApplicationServices;
}
