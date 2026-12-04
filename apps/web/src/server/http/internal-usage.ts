import { requireAgent, authorizeApplication, authorizeUsage } from "../modules/usage/public";
import { readJson, jsonResponse, errorResponse } from "./responses";
export async function internalUsage(req: Request, mode: "application" | "usage") {
  try {
    requireAgent(req.headers.get("authorization"));
    const body = await readJson(req);
    return jsonResponse(
      mode === "application" ? await authorizeApplication(body) : await authorizeUsage(body),
    );
  } catch (error) {
    return errorResponse(error);
  }
}
