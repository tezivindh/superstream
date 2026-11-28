// Phone navigation (Android, not TV): a fixed bottom tab bar with labels,
// like Netflix. Desktop and Android TV keep the Sidebar.
import { HomeIcon, SearchIcon, BookmarkIcon, SettingsIcon } from "./Icons";

const TABS = [
  { id: "home", label: "Home", icon: HomeIcon },
  { id: "search", label: "Search", icon: SearchIcon },
  { id: "history", label: "My List", icon: BookmarkIcon },
  { id: "settings", label: "Settings", icon: SettingsIcon },
];

export default function MobileTabBar({ page, searchOpen, onNavigate, onSearch }) {
  // Detail pages belong to whichever tab the user came from; show Home lit.
  const current = searchOpen
    ? "search"
    : TABS.some((t) => t.id === page)
      ? page
      : "home";
  return (
    <nav className="tabbar" aria-label="Main">
      {TABS.map(({ id, label, icon: Icon }) => (
        <button
          key={id}
          className={`tabbar-btn${current === id ? " active" : ""}`}
          aria-current={current === id ? "page" : undefined}
          onClick={() => (id === "search" ? onSearch() : onNavigate(id))}
        >
          <Icon />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}
