import { handleError, handleRequest } from "./app";
import type { Env } from "./types";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handleRequest(request, env);
    } catch (error) {
      return handleError(error);
    }
  },
};
