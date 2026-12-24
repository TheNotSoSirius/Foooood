//
//  InventoryView.swift
//  Foooood
//
//  The Inventory tab: what's at home, soonest to go bad first. Items checked off on the shopping list appear here
//  automatically; add others by typing. Swipe right when used up, left when tossed. Tap to change the bought date or
//  how many days it stays good (remembered for next time).
//

import SwiftData
import SwiftUI

struct InventoryView: View {
    /// False while this screen sits hidden behind another Mac section; its toolbar then stays out of the window.
    @Environment(\.sectionActive) private var sectionActive
    @Environment(\.modelContext) private var context
    @Query(sort: \InventoryItem.boughtAt) private var items: [InventoryItem]
    /// What's on the shopping list: likely what was just bought, so it's suggested first.
    @Query(filter: #Predicate<ShoppingItem> { !$0.bought }) private var listItems: [ShoppingItem]
    @State private var newItem = ""
    @State private var editing: InventoryItem?
    @State private var remindersDenied = false
    @FocusState private var addFieldFocused: Bool
    /// Bumped when the used/tossed log changes, so This Month redraws.
    @State private var logVersion = 0
    @State private var confirmClear = false
    /// By use-by date, by category, or a card per category; soonest to go bad first in each.
    @AppStorage("homeLayout") private var layout = KitchenLayout.initial("homeByCategory")
    @State private var openCategory: OpenCategory?
    @State private var confirmClearTossed = false

    private var sorted: [InventoryItem] { items.sorted { $0.useBy < $1.useBy } }
    private var soon: [InventoryItem] { sorted.filter(\.useSoon) }
    private var later: [InventoryItem] { sorted.filter { !$0.useSoon } }
    private var groups: [StoreSections.Group<InventoryItem>] { StoreSections.shared.grouped(sorted, key: \.key) }
    /// Items whose shelf life is known. ContentView asks about the others, and that answer includes their section.
    private var sortable: [InventoryItem] { items.filter { $0.useWithinDays != nil } }
    /// Changes when there may be something new to sort.
    private var categoryTaskID: [String] { layout.isGrouped ? items.map { $0.key + ($0.useWithinDays == nil ? "?" : "") }.sorted() : [] }

    var body: some View {
        AdaptiveNavigation {
            List {
                if layout == .cards {
                    if !items.isEmpty {
                        CategoryCardGrid(groups: groups, open: $openCategory, name: \.name) { items in
                            let soon = items.filter(\.useSoon).count
                            return soon > 0 ? "\(soon) to use soon" : nil
                        }
                    }
                } else if layout == .sections {
                    ForEach(groups) { group in
                        CollapsibleSection(id: "home.\(group.id)", title: group.title, count: group.items.count, symbol: group.symbol) {
                            ForEach(group.items) { row($0) }
                        }
                    }
                } else {
                    if !soon.isEmpty {
                        CollapsibleSection(id: "home.useSoon", title: "Use Soon", count: soon.count, color: Theme.chili) {
                            ForEach(soon) { row($0) }
                        }
                    }
                    if !later.isEmpty {
                        // "Later" confused the owner (2026-12-22): these are the things that keep a while yet.
                        CollapsibleSection(id: "home.fresh", title: soon.isEmpty ? "All Fresh" : "Still Fresh", count: later.count, color: Theme.herb) {
                            ForEach(later) { row($0) }
                        }
                    }
                }
                if month.used + month.tossed > 0 {
                    CollapsibleSection(id: "home.thisMonth", title: "This Month") {
                        wasteLine
                        if month.tossed > 0 {
                            Button("Clear Tossed", systemImage: "trash", role: .destructive) { confirmClearTossed = true }
                        }
                    } footer: {
                        if !month.tossedNames.isEmpty {
                            Text("Tossed: \(month.tossedNames.prefix(6).formatted(.list(type: .and))).")
                        }
                    }
                }
            }
            .overlay {
                if items.isEmpty {
                    ContentUnavailableView {
                        Label("Nothing here yet", systemImage: "refrigerator")
                    } description: {
                        Text("Items you check off your list, or scan from a receipt, show up here with a reminder before they go bad.")
                    }
                    .allowsHitTesting(false)
                    .padding(.top, 120)
                }
            }
            .themedList()
            // Frozen top: the counts and the add field stay put while the list scrolls.
            .frozenTop(guide: .atHome) {
                #if os(iOS)
                KitchenPicker()
                #endif
                    Masthead(leading: "The pantry",
                             trailing: soon.isEmpty ? "\(items.count) at home" : "\(items.count) at home · \(soon.count) use soon")
                    AddField(prompt: "Add something you bought today", text: $newItem, focus: $addFieldFocused,
                             suggest: { Autocomplete.groceries($0, boost: listItems.map(\.name), exclude: Set(items.map(\.key))) },
                             onSubmit: addTyped)
                        .addFieldCard()
                    Group {
                        if remindersDenied {
                            Text("Reminders are off. Turn on notifications for Foooood in Settings to get them.")
                        } else if !items.isEmpty {
                            Text("Reminders at 9 am the day before and the morning of each use-by day.")
                        }
                    }
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            .brandTitle("At Home")
            .kitchenSwitcher()
            .categoryPage($openCategory, groups: groups) { items in ForEach(items) { row($0) } }
            .toolbar { if sectionActive {
                #if os(macOS)
                ToolbarSpacer(.flexible) // pushes the buttons to the right edge, away from the logo
                #endif
                ToolbarItem(placement: .trailingActions) {
                    KitchenLayoutMenu(layout: $layout, listTitle: "By Use-By Date")
                }
                ToolbarItem(placement: .trailingActions) {
                    Menu("More", systemImage: "ellipsis.circle") {
                        Button("Clear All", systemImage: "trash", role: .destructive) { confirmClear = true }
                            .disabled(items.isEmpty)
                    }
                }
            } }
            // On the whole screen, not on a Section: a Section passes its modifiers to every row (two dialogs).
            .confirmationDialog("Clear the tossed list?", isPresented: $confirmClearTossed, titleVisibility: .visible) {
                Button("Clear \(month.tossed) Tossed", role: .destructive) {
                    PantryLog.clearTossed()
                    withAnimation { logVersion += 1 }
                }
            } message: {
                Text("Forgets what was tossed (on both devices if sync is on). Used-up counts stay.")
            }
            .confirmationDialog("Clear everything at home?", isPresented: $confirmClear, titleVisibility: .visible) {
                Button("Clear All \(items.count) Items", role: .destructive, action: clearAll)
            } message: {
                Text("Removes all \(items.count) items and their use-by reminders. This month's used/tossed counts stay as they are.")
            }
            .sheet(item: $editing) { item in
                NavigationStack {
                    InventoryEditView(item: item)
                }
                #if os(macOS)
                .frame(minWidth: 380, minHeight: 320)
                #endif
            }
            .task(id: categoryTaskID) {
                guard layout.isGrouped else { return }
                StoreSections.shared.guess(items.filter { $0.useWithinDays == nil }.map { MatchRequestItem(key: $0.key, name: $0.name) })
                await StoreSections.shared.load(sortable.map { MatchRequestItem(key: $0.key, name: $0.name) })
            }
            .task(id: items.count) { remindersDenied = await UseByReminders.isDenied() }
        }
    }

    private func row(_ item: InventoryItem) -> some View {
        Button {
            editing = item
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    FoodIconView(name: item.name)
                    Text(item.name.capitalized(with: .current))
                        .font(.body.weight(.medium))
                        .foregroundStyle(.primary)
                    Spacer(minLength: 8)
                    Text(leftText(item))
                        .font(.caption.weight(.bold).monospacedDigit())
                        .foregroundStyle(item.daysLeft <= 2 ? .white : color(item))
                        .padding(.horizontal, 9)
                        .padding(.vertical, 4)
                        .background(item.daysLeft <= 2 ? AnyShapeStyle(color(item)) : AnyShapeStyle(color(item).opacity(0.14)), in: .capsule)
                }
                HStack(spacing: 6) {
                    if item.remaining < 1 {
                        Gauge(value: item.remaining) { EmptyView() }
                            .gaugeStyle(.accessoryLinearCapacity)
                            .tint(Theme.herb)
                            .frame(width: 34)
                        Text(QuantityText.format(item.remaining) + " left")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Theme.herb)
                    }
                    Text(detailText(item))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                if let tip = item.tip {
                    Text(tip)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .italic()
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .swipeActions(edge: .leading) {
            Button("Used Up", systemImage: "checkmark") { remove(item, .used) }
                .tint(.green)
            Button("Used Some", systemImage: "circle.lefthalf.filled") { useSome(item) }
                .tint(Theme.herb.opacity(0.7))
        }
        .swipeActions(edge: .trailing) {
            Button("Tossed", systemImage: "trash", role: .destructive) { remove(item, .tossed) }
        }
        .contextMenu {
            Button("Used Some", systemImage: "circle.lefthalf.filled") { useSome(item) }
            Button("Used Up", systemImage: "checkmark") { remove(item, .used) }
            Button("Tossed", systemImage: "trash", role: .destructive) { remove(item, .tossed) }
        }
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens details. Swipe right when used, left when tossed.")
    }

    private func leftText(_ item: InventoryItem) -> String {
        switch item.daysLeft {
        case ..<0: "Past use-by"
        case 0: "Use today"
        case 1: "1 day left"
        default: "\(item.daysLeft) days left"
        }
    }

    private func color(_ item: InventoryItem) -> Color {
        switch item.daysLeft {
        case ...0: Theme.chili
        case 1...2: Theme.saffron
        default: .secondary
        }
    }

    private func detailText(_ item: InventoryItem) -> String {
        let bought = item.boughtAt.formatted(.dateTime.month(.abbreviated).day())
        // The year shows when it isn't this year (rice bought Dec 21 lasts to Dec 21 next year).
        let sameYear = Calendar.current.isDate(item.useBy, equalTo: .now, toGranularity: .year)
        let useBy = item.useBy.formatted(sameYear ? .dateTime.month(.abbreviated).day() : .dateTime.month(.abbreviated).day().year())
        var parts = ["Bought \(bought)", "use by \(useBy)\(item.useWithinDays == nil ? " (about a week, checking…)" : "")"]
        if let storage = item.storage { parts.append(storage) }
        return parts.joined(separator: " · ")
    }

    private func remove(_ item: InventoryItem, _ outcome: PantryLog.Outcome) {
        PantryLog.record(item, outcome)
        logVersion += 1
        withAnimation { context.delete(item) }
    }

    /// Clear All: empties At Home (not counted as used or tossed). Reminders follow on their own.
    private func clearAll() {
        withAnimation {
            for item in items { context.delete(item) }
        }
    }

    /// All → half → a quarter → used up.
    private func useSome(_ item: InventoryItem) {
        if item.remaining > 0.5 {
            withAnimation { item.remaining = 0.5 }
        } else if item.remaining > 0.25 {
            withAnimation { item.remaining = 0.25 }
        } else {
            remove(item, .used)
        }
    }

    private var month: PantryLog.Month {
        _ = logVersion
        return PantryLog.thisMonth()
    }

    /// "Used 12 · tossed 2, down from 5 last month".
    private var wasteLine: some View {
        let m = month
        return HStack(spacing: 16) {
            VStack(alignment: .leading, spacing: 2) {
                Text("\(m.used)").font(.system(.title, design: .serif).weight(.bold)).foregroundStyle(Theme.herb)
                Text("USED UP").font(.caption2.weight(.semibold)).tracking(1).foregroundStyle(.secondary)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text("\(m.tossed)").font(.system(.title, design: .serif).weight(.bold)).foregroundStyle(m.tossed > 0 ? Theme.chili : Theme.herb)
                Text("TOSSED").font(.caption2.weight(.semibold)).tracking(1).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            if m.tossedLastMonth > 0 || m.tossed > 0 {
                let better = m.tossed <= m.tossedLastMonth
                Label(m.tossedLastMonth == 0 ? "First month" : better ? "Down from \(m.tossedLastMonth)" : "Up from \(m.tossedLastMonth)",
                      systemImage: better ? "arrow.down.right" : "arrow.up.right")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(better ? Theme.herb : Theme.chili)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func addTyped() {
        let text = newItem.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        withAnimation { _ = context.addToInventory(name: text) }
        newItem = ""
        Task { await UseByReminders.requestPermissionIfNeeded() }
    }
}

/// Change when it was bought and how long it stays good. The number of days is remembered for this item.
struct InventoryEditView: View {
    @Bindable var item: InventoryItem
    @Environment(\.dismiss) private var dismiss

    private var days: Binding<Int> {
        Binding(
            get: { item.useWithinDays ?? InventoryItem.assumedDays },
            set: { value in
                item.useWithinDays = value
                ShelfLifeMemory.set(value, for: item.key)
            }
        )
    }

    var body: some View {
        Form {
            Section {
                DatePicker("Bought", selection: $item.boughtAt, in: ...Date.now, displayedComponents: .date)
                Stepper(value: days, in: 1...365) {
                    Text("Good for \(days.wrappedValue) day\(days.wrappedValue == 1 ? "" : "s")")
                }
                Picker("Left", selection: $item.remaining) {
                    Text("All").tag(1.0)
                    Text("¾").tag(0.75)
                    Text("½").tag(0.5)
                    Text("¼").tag(0.25)
                }
            } footer: {
                Text("Use by \(item.useBy.formatted(date: .complete, time: .omitted)). The number of days is remembered for the next time you buy \(item.name).")
            }
            if let tip = item.tip {
                Section("Tip") {
                    Text(tip)
                }
            }
        }
        .formStyle(.grouped)
        .navigationTitle(item.name.capitalized(with: .current))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Done") { dismiss() }
            }
        }
    }
}

#Preview {
    let container = try! ModelContainer(for: InventoryItem.self, configurations: ModelConfiguration(isStoredInMemoryOnly: true))
    let context = container.mainContext
    let avocado = InventoryItem(key: "avocado", name: "avocado", boughtAt: .now.addingTimeInterval(-3 * 86_400), useWithinDays: 4)
    avocado.storage = "counter"
    avocado.tip = "Ripen on the counter, then refrigerate."
    context.insert(avocado)
    context.insert(InventoryItem(key: "cilantro", name: "cilantro", useWithinDays: 7))
    context.insert(InventoryItem(key: "rice", name: "basmati rice", useWithinDays: 365))
    return InventoryView().modelContainer(container)
}
