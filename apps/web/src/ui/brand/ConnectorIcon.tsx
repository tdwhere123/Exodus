import {
  GithubLogo,
  GitlabLogo,
  FigmaLogo,
  NotionLogo,
  SlackLogo,
  StripeLogo,
  DropboxLogo,
  Triangle,
  CircleHalf,
  Stack,
  ChartLine,
  CirclesThree,
  Cloud,
  Lightning,
  BookOpen,
  Palette,
  Globe,
  type Icon,
  type IconProps,
} from "../icons";

const marks: Record<string, Icon> = {
  github: GithubLogo,
  gitlab: GitlabLogo,
  figma: FigmaLogo,
  notion: NotionLogo,
  slack: SlackLogo,
  stripe: StripeLogo,
  dropbox: DropboxLogo,
  linear: CircleHalf,
  vercel: Triangle,
  atlassian: Stack,
  cloudflare: Cloud,
  supabase: Lightning,
  hubspot: ChartLine,
  asana: CirclesThree,
  canva: Palette,
  "microsoft-learn": BookOpen,
  "aws-knowledge": Cloud,
  sentry: Globe,
};

export function ConnectorIcon({
  service,
  fallback,
  ...props
}: IconProps & { service: string; fallback: Icon }) {
  const key = service.toLowerCase();
  const Mark = Object.hasOwn(marks, key) ? (marks[key] ?? fallback) : fallback;
  return <Mark {...props} />;
}
