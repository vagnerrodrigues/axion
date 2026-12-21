import { ArticleEditor } from "@/components/knowledge/Knowledge";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <ArticleEditor id={(await params).id} />;
}
