import { internalUsage } from "@/server/http/internal-usage";
export const POST = (request: Request) => internalUsage(request, "application");
