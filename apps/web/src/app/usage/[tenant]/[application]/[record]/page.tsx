import { UsageDetail } from "@/features/usage/detail";
export default async function Page({
  params,
}: {
  params: Promise<{ tenant: string; application: string; record: string }>;
}) {
  const { tenant, application, record } = await params;
  return (
    <UsageDetail
      key={[tenant, application, record].join("/")}
      tenant={tenant}
      application={application}
      record={record}
    />
  );
}
