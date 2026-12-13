// Google Workspace product marks, bundled from www.gstatic.com/images/branding/product/2x/.
import calendar from "~/assets/integrations/calendar.png";
import docs from "~/assets/integrations/docs.png";
import drive from "~/assets/integrations/drive.png";
import gmail from "~/assets/integrations/gmail.png";
import sheets from "~/assets/integrations/sheets.png";

const marks = { calendar, docs, drive, gmail, sheets };

export function ServiceMark({
  service,
  size = 24,
}: {
  service: keyof typeof marks;
  size?: number;
}) {
  return <img src={marks[service]} width={size} height={size} alt="" draggable={false} />;
}
