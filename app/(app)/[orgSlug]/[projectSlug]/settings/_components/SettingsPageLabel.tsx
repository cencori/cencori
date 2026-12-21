export function SettingsPageLabel({ title, description }: { title: string; description: string }) {
  return (
    <header className="border-b border-border/35 pb-5">
      <h1 className="text-xl font-medium tracking-tight">{title}</h1>
      <p className="mt-1 max-w-2xl text-xs leading-5 text-muted-foreground">{description}</p>
    </header>
  );
}
