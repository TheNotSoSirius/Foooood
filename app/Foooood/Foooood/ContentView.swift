//
//  ContentView.swift
//  Foooood
//

import SwiftData
import SwiftUI

/// Which tab is showing, shared with the menu bar commands (⌘1–3, ⌘N, ⌘F) and widget links (foooood://…).
@Observable
final class AppRouter {
    /// The one router every screen uses directly (see PreferencesStore.shared).
    static let shared = AppRouter()

    /// Tonight, Kitchen, Shopping. (Recipe search lives inside Tonight since 2026-12-20.)
    enum Tab: Hashable { case tonight, kitchen, shopping
        static let macOrder: [Tab] = [.tonight, .kitchen, .shopping]
        var macTitle: String {
            switch self {
            case .tonight: "Tonight"
            case .kitchen: "Kitchen"
            case .shopping: "Shopping"
            }
        }
    }
    var tab: Tab = .tonight
    /// Bumped by ⌘F / the magnifier / foooood://recipes: Tonight opens its recipe Search.
    var searchRequest = 0
    /// Bumped by ⌘N: the shopping list focuses its add field.
    var addItemRequest = 0
    /// A foooood://sync?key=… link was opened: show the Sync screen with it filled in.
    var pendingSyncKey: String?

    /// Recipe search: shown inside Tonight, with a back button.
    func openSearch() {
        tab = .tonight
        searchRequest += 1
    }

    func openKitchen(_ section: KitchenSection) {
        UserDefaults.standard.set(section.rawValue, forKey: KitchenSection.storageKey)
        tab = .kitchen
    }

    /// foooood://tonight, foooood://kitchen (the list), foooood://home (At Home).
    func open(_ url: URL) {
        switch url.host() {
        case "sync": pendingSyncKey = SyncKey.parse(url.absoluteString)
        case "kitchen": openKitchen(.list)
        case "home": openKitchen(.pantry)
        case "recipes": openSearch()
        case "shopping": tab = .shopping
        default: tab = .tonight
        }
    }
}

struct ContentView: View {
    private let api = APIClient()
    @Query(filter: #Predicate<ShoppingItem> { !$0.haveIt && !$0.bought }) private var toBuy: [ShoppingItem]
    @Query private var inventory: [InventoryItem]
    private var router: AppRouter { .shared }
    @Environment(\.modelContext) private var context
    @Environment(\.scenePhase) private var scenePhase
    @State private var pendingSync: Task<Void, Never>?
    #if os(macOS)
    @State private var openedTabs: Set<AppTab> = []
    #endif

    typealias AppTab = AppRouter.Tab

    private var useSoon: [InventoryItem] { inventory.filter(\.useSoon).sorted { $0.useBy < $1.useBy } }

    /// Items still waiting for a "good for N days" suggestion from the server.
    private var unknownShelfLife: [String] { Array(Set(inventory.filter { $0.useWithinDays == nil }.map(\.key))).sorted() }
    /// Changes whenever a reminder would change.
    private var reminderSignature: String {
        inventory.map { "\($0.name)|\(Int($0.useBy.timeIntervalSince1970))" }.sorted().joined(separator: ",")
    }

    var body: some View {
        root
        .fontDesign(.rounded)
        .onOpenURL { router.open($0) }
        .sheet(isPresented: Binding(get: { router.pendingSyncKey != nil }, set: { if !$0 { router.pendingSyncKey = nil } })) {
            NavigationStack {
                SyncView(prefilledKey: router.pendingSyncKey)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Done") { router.pendingSyncKey = nil }
                        }
                    }
            }
            #if os(macOS)
            .frame(minWidth: 460, minHeight: 520)
            #endif
        }
        // Sync between devices: on open, every 45 s while open, and a few seconds after changes here.
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await SyncEngine.shared.sync(context)
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(45))
                guard !Task.isCancelled, scenePhase == .active else { break }
                await SyncEngine.shared.sync(context)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: ModelContext.didSave)) { _ in scheduleSync() }
        .onReceive(NotificationCenter.default.publisher(for: UserDefaults.didChangeNotification)) { _ in scheduleSync() }
        .task(id: unknownShelfLife) { await fillShelfLife(unknownShelfLife) }
        // Price drops: checked when the app comes to the front (at most every 20 hours), and in the background.
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await PriceWatch.checkIfDue(api: api, context: context)
            #if os(iOS)
            PriceWatch.scheduleBackgroundCheck()
            #endif
        }
        .task(id: reminderSignature) {
            WidgetBridge.saveSoon(inventory)
            await UseByReminders.reschedule(inventory.map { UseByReminders.Due(name: $0.name, useBy: $0.useBy, key: $0.key) })
        }
        #if os(macOS)
        // Smallest Mac window that still lays out cleanly; any size above this works, including full screen.
        .frame(minWidth: 420, minHeight: 480)
        #endif
    }
}

extension ContentView {
    #if os(macOS)
    /// The Mac: a floating sidebar (Tonight, Kitchen, Search) beside the section. Each section keeps its own
    /// navigation stack, so a recipe opens in place with a back button.
    /// No NavigationSplitView and no tearing down: a section is built the first time it is opened and then kept,
    /// only hidden, like tabs are. Switching sections in a split view destroyed the old section's list while macOS
    /// was laying out the window, and SwiftUI crashed ("AttributeGraph precondition failure: invalid type ID 0").
    var root: some View {
        HStack(alignment: .top, spacing: 0) {
            MacSidebar(badge: toBuy.count + useSoon.count)
                .padding(.leading, 12)
                .padding(.top, 12)
            ZStack {
                ForEach(AppTab.macOrder, id: \.self) { tab in
                    if openedTabs.contains(tab) {
                        NavigationStack { macSection(tab) }
                            .environment(\.sectionActive, router.tab == tab)
                            .opacity(router.tab == tab ? 1 : 0)
                            .allowsHitTesting(router.tab == tab)
                            .accessibilityHidden(router.tab != tab)
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(Theme.page)
        // Same window chrome on every section: the title is the section's name and the toolbar always shows,
        // so switching sections never moves the sidebar or the page.
        .navigationTitle(router.tab.macTitle)
        .toolbar(.visible, for: .windowToolbar)
        .onAppear { openedTabs.insert(router.tab) }
        .onChange(of: router.tab) { _, tab in openedTabs.insert(tab) }
    }

    @ViewBuilder
    private func macSection(_ tab: AppTab) -> some View {
        switch tab {
        case .tonight: TonightView(api: api)
        case .kitchen: KitchenView()
        case .shopping: CatalogView(api: api)
        }
    }
    #else
    /// iPhone and iPad: tabs (a sidebar on iPad if you like), the bar shrinking as you scroll.
    var root: some View {
        @Bindable var nav = router
        return TabView(selection: $nav.tab) {
            Tab("Tonight", systemImage: "fork.knife", value: AppTab.tonight) {
                TonightView(api: api)
            }
            Tab("Kitchen", systemImage: "basket", value: AppTab.kitchen) {
                KitchenView()
            }
            .badge(toBuy.count + useSoon.count)
            Tab("Shopping", systemImage: "cart", value: AppTab.shopping) {
                CatalogView(api: api)
            }
        }
        .tabViewStyle(.sidebarAdaptable)
        .tabBarMinimizeBehavior(.onScrollDown)
        .modifier(KitchenAccessory(useSoon: useSoon, toBuy: toBuy.count, open: openKitchen))
    }
    #endif

    /// Waits for things to settle (several quick edits → one sync).
    fileprivate func scheduleSync() {
        guard SyncEngine.shared.isOn, SyncEngine.shared.status != .syncing else { return }
        pendingSync?.cancel()
        pendingSync = Task {
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled else { return }
            await SyncEngine.shared.sync(context)
        }
    }

    fileprivate func openKitchen(_ section: KitchenSection) {
        router.openKitchen(section)
    }

    /// Ask the server how long new items stay good (it remembers; Claude suggests once per item).
    fileprivate func fillShelfLife(_ keys: [String]) async {
        guard !keys.isEmpty else { return }
        let items = keys.map { key in MatchRequestItem(key: key, name: inventory.first { $0.key == key }?.name ?? key) }
        guard let response = try? await api.shelfLife(items) else { return } // try again next launch
        let byKey = Dictionary(response.items.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
        SectionMemory.save(Dictionary(response.items.compactMap { i in i.section.map { (i.key, $0) } }, uniquingKeysWith: { a, _ in a }))
        for item in inventory where item.useWithinDays == nil {
            guard let info = byKey[item.key] else { continue }
            item.useWithinDays = ShelfLifeMemory.days(for: item.key) ?? info.days
            item.storage = info.storage
            item.tip = info.tip
        }
    }
}

#if os(iOS)
/// The strip floating over the tab bar: what to use up soon, or what's left to buy. Tap to open it in Kitchen.
private struct KitchenAccessory: ViewModifier {
    let useSoon: [InventoryItem]
    let toBuy: Int
    let open: (KitchenSection) -> Void

    func body(content: Content) -> some View {
        if #available(iOS 26.1, *) {
            content.tabViewBottomAccessory(isEnabled: !useSoon.isEmpty || toBuy > 0) { strip }
        } else {
            content.tabViewBottomAccessory { strip }
        }
    }

    private var strip: some View {
        Button {
            open(useSoon.isEmpty ? .list : .pantry)
        } label: {
            HStack(spacing: 10) {
                if let first = useSoon.first {
                    Image(systemName: "clock.badge.exclamationmark")
                        .foregroundStyle(Theme.chili)
                    let label = Text(first.daysLeft <= 0 ? "Use today:" : "Use soon:").fontWeight(.semibold)
                    Text("\(label) \(useSoon.prefix(3).map { $0.name.capitalized(with: .current) }.formatted(.list(type: .and)))")
                } else if toBuy > 0 {
                    Image(systemName: "cart")
                        .foregroundStyle(Theme.saffron)
                    Text("\(toBuy) to buy").fontWeight(.semibold)
                    Text("· Where to Buy").foregroundStyle(.secondary)
                } else {
                    Image(systemName: "checkmark.seal")
                        .foregroundStyle(Theme.herb)
                    Text("All stocked up")
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
            .font(.subheadline)
            .lineLimit(1)
            .padding(.horizontal, 16)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}
#endif

#Preview {
    ContentView()
        .environment(AppRouter())
        .environment(PreferencesStore())
        .environment(FavoritesStore())
        .modelContainer(for: [KeptRecipe.self, ShoppingItem.self, InventoryItem.self], inMemory: true)
}

#if os(macOS)
/// The Mac's floating sidebar: a rounded glass panel with the three sections.
private struct MacSidebar: View {
    let badge: Int
    private var router: AppRouter { .shared }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            row(.tonight, "Tonight", "fork.knife", count: 0)
            row(.kitchen, "Kitchen", "basket", count: badge)
            row(.shopping, "Shopping", "cart", count: 0)
        }
        .padding(6)
        .frame(width: 180)
        .fixedSize(horizontal: false, vertical: true)   // only as tall as its three rows
        .glassEffect(.regular, in: .rect(cornerRadius: 14))
    }

    private func row(_ tab: AppRouter.Tab, _ title: String, _ symbol: String, count: Int) -> some View {
        let selected = router.tab == tab
        return Button {
            router.tab = tab
        } label: {
            HStack {
                Label(title, systemImage: symbol)
                Spacer()
                if count > 0 {
                    Text(count, format: .number)
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .contentShape(.rect)
            .background(selected ? AnyShapeStyle(.tint.opacity(0.18)) : AnyShapeStyle(.clear),
                        in: .rect(cornerRadius: 8))
            .foregroundStyle(selected ? AnyShapeStyle(.tint) : AnyShapeStyle(.primary))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}
#endif
