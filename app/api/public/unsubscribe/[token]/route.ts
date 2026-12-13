import { addUnsubscribe } from "@/lib/prospects/suppression";
import { handleUnsubscribeGet, handleUnsubscribePost } from "@/lib/prospects/unsubscribe";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ token: string }> };

export async function POST(_request: Request, context: RouteContext) {
  const { token } = await context.params;
  return handleUnsubscribePost(token, { addUnsubscribe });
}

export function GET() {
  return handleUnsubscribeGet();
}
