import { Header } from "@/components/console/Header";
import { HelpPanelProvider } from "@/components/console/HelpPanel";
import { requireAccount } from "@/lib/session";

export default async function ConsoleLayout({ children }: LayoutProps<"/console">) {
  const account = await requireAccount();
  return (
    <div className="flex min-h-screen flex-col bg-console">
      <Header
        account={{
          accountId: account.accountId,
          accountName: account.accountName,
          email: account.email,
          region: account.region,
        }}
      />
      <HelpPanelProvider>
        <main className="flex-1 pb-10">{children}</main>
      </HelpPanelProvider>
    </div>
  );
}
