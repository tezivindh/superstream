// Phone navigation (Android, not TV): a fixed bottom tab bar with labels,
// like Netflix. Desktop and Android TV keep the Sidebar.
import { useTranslation } from "react-i18next";
import { HomeIcon, SearchIcon, BookmarkIcon, SettingsIcon } from "./Icons";

const TABS = [
  { id: "home", key: "tabs.home", label: "Home", icon: HomeIcon },
  { id: "search", key: "tabs.search", label: "Search", icon: SearchIcon },
  { id: "history", key: "tabs.myList", label: "My List", icon: BookmarkIcon },
  { id: "settings", key: "tabs.settings", label: "Settings", icon: SettingsIcon },
];

export default function MobileTabBar({ page, rootTab, searchOpen, onNavigate, onSearch }) {
  const { t } = useTranslation();
  // Detail pages belong to the tab the user opened them from.
  const current = searchOpen
    ? "search"
    : TABS.some((x) => x.id === page)
      ? page
      : TABS.some((x) => x.id === rootTab)
        ? rootTab
        : "home";
  return (
    <nav className="tabbar" aria-label="Main">
      {TABS.map(({ id, key, label, icon: Icon }) => (
        <button
          key={id}
          className={`tabbar-btn${current === id ? " active" : ""}`}
          aria-current={current === id ? "page" : undefined}
          onClick={() => (id === "search" ? onSearch() : onNavigate(id))}
        >
          <Icon />
          <span>{t(key, label)}</span>
        </button>
      ))}
    </nav>
  );
}
