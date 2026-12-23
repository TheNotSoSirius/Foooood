//
//  WeekPlanView.swift
//  Foooood
//
//  The week plan: lunch and dinner for the next 7 days. Each meal takes free text, a pasted YouTube link (the video
//  shows), or a recipe planned from its calendar button. "Shop for the Week" puts
//  every planned dish's ingredients on the list in one go, combined, leaving out what's already At Home.
//

import SwiftData
import SwiftUI

struct WeekPlanView: View {
    let api: APIClient
    @Environment(\.dismiss) private var dismiss
    @Environment(\.modelContext) private var context
    @Query private var kept: [KeptRecipe]
    @Query private var inventory: [InventoryItem]
    @State private var shopped: (added: Int, atHome: Int)?
    /// What's typed in each box, by MealNotes.key(day, meal).
    @State private var notes: [String: String] = MealNotes.all
    /// Boxes whose YouTube link is being looked up, and ones whose link couldn't be added.
    @State private var resolving: Set<String> = []
    @State private var failures: [String: String] = [:]
    /// Videos already tried and refused, so typing more in that box doesn't look them up again.
    @State private var refusedIDs: Set<String> = []
    /// Meals with a video where "Add Note" was tapped (the box shows then; otherwise only the video does).
    @State private var addingNote: Set<String> = []

    private var days: [Date] {
        let today = Calendar.current.startOfDay(for: .now)
        return (0..<7).compactMap { Calendar.current.date(byAdding: .day, value: $0, to: today) }
    }

    private func planned(on day: Date) -> [KeptRecipe] {
        kept.filter { $0.plannedFor.map { Calendar.current.isDate($0, inSameDayAs: day) } ?? false }
    }

    private func planned(on day: Date, _ meal: Meal) -> [KeptRecipe] {
        planned(on: day).filter { $0.meal == meal }
    }

    private var plannedThisWeek: [KeptRecipe] { days.flatMap(planned(on:)) }

    /// Meals with something in them: a video or some text.
    private var filledCount: Int {
        days.reduce(0) { total, day in
            total + Meal.allCases.filter { meal in
                !planned(on: day, meal).isEmpty || !(notes[MealNotes.key(day, meal)] ?? "").trimmingCharacters(in: .whitespaces).isEmpty
            }.count
        }
    }

    var body: some View {
        NavigationStack {
            List {
                Masthead(leading: "The week ahead", trailing: "\(filledCount) planned")
                    .mastheadRow()
                ForEach(days, id: \.self) { day in
                    Section {
                        ForEach(Meal.allCases) { meal in
                            let key = MealNotes.key(day, meal)
                            let dishes = planned(on: day, meal)
                            let hasNote = !(notes[key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                            // Every row has its own id: the same meals repeat in every day's section.
                            HStack {
                                Label(meal.title, systemImage: meal.symbol)
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(.secondary)
                                    .textCase(.uppercase)
                                Spacer()
                                // With a video planned, the box only shows once there's a note (or you add one).
                                if !dishes.isEmpty && !hasNote && !addingNote.contains(key) {
                                    Button("Add Note", systemImage: "square.and.pencil") {
                                        withAnimation { _ = addingNote.insert(key) }
                                    }
                                    .labelStyle(.iconOnly)
                                    .buttonStyle(.borderless)
                                    .foregroundStyle(.secondary)
                                    .help("Add a note to this meal")
                                }
                            }
                            .listRowSeparator(.hidden)
                            .id("\(key)|label")
                            ForEach(dishes) { record in
                                if let video = record.video {
                                    NavigationLink(value: video) {
                                        VideoRow(video: video)
                                    }
                                    .swipeActions {
                                        Button("Remove", systemImage: "calendar.badge.minus", role: .destructive) { unplan(record) }
                                    }
                                    .contextMenu {
                                        Button("Remove From Plan", systemImage: "calendar.badge.minus", role: .destructive) { unplan(record) }
                                    }
                                    .listRowSeparator(.hidden)
                                    .id("\(key)|\(record.videoID)")
                                }
                            }
                            if dishes.isEmpty || hasNote || addingNote.contains(key) {
                                noteField(day, meal)
                                    .id("\(key)|note")
                            }
                        }
                    } header: {
                        SectionHeading(title: dayTitle(day), color: Theme.saffron)
                    }
                }
                Section {
                } footer: {
                    Text("Type anything (leftovers, eating out, dal chawal), or paste a YouTube recipe link to add the video. You can also plan a dinner from any recipe: tap \(Image(systemName: "calendar.badge.plus")) at the top of the recipe.")
                }
            }
            .themedList()
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 6) {
                    if let shopped {
                        Text("Added \(shopped.added) to your list" + (shopped.atHome > 0 ? ", skipped \(shopped.atHome) already At Home." : "."))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    Button(action: shopForWeek) {
                        Label("Shop for the Week", systemImage: "cart.badge.plus")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .buttonBorderShape(.capsule)
                    .controlSize(.large)
                    .fontWeight(.semibold)
                    .disabled(plannedThisWeek.isEmpty)
                    .sensoryFeedback(.success, trigger: shopped?.added) { _, new in new != nil }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .background(.bar)
            }
            .navigationTitle("This Week")
            .navigationDestination(for: FeedVideo.self) { video in
                RecipeView(video: video, api: api)
            }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .onAppear(perform: clearPastPlans)
            // The other device typed something: show it.
            .onReceive(NotificationCenter.default.publisher(for: .fooooodSettingsSynced)) { _ in notes = MealNotes.all }
        }
    }

    /// The free-text box for one meal. A YouTube link typed or pasted here becomes the video.
    @ViewBuilder
    private func noteField(_ day: Date, _ meal: Meal) -> some View {
        let key = MealNotes.key(day, meal)
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                TextField(planned(on: day, meal).isEmpty ? "Anything, or a YouTube link" : "Note, like “double it”",
                          text: Binding(
                            get: { notes[key] ?? "" },
                            set: { text in
                                notes[key] = text
                                MealNotes.set(text, day: day, meal: meal)
                                if let id = MealNotes.youTubeID(in: text), !refusedIDs.contains(id) {
                                    failures[key] = nil
                                    addVideo(id, day: day, meal: meal)
                                } else if MealNotes.youTubeID(in: text) == nil {
                                    failures[key] = nil
                                }
                            }),
                          axis: .vertical)
                    .lineLimit(1...4)
                    .submitLabel(.done)
                if resolving.contains(key) {
                    ProgressView().controlSize(.small)
                }
            }
            if let failure = failures[key] {
                Text(failure).font(.caption).foregroundStyle(Theme.chili)
            }
        }
    }

    /// Looks the video up (its recipe too) and plans it for that meal; the link leaves the box. If it can't be added,
    /// the text stays as typed.
    private func addVideo(_ id: String, day: Date, meal: Meal) {
        let key = MealNotes.key(day, meal)
        guard !resolving.contains(key) else { return }
        resolving.insert(key)
        Task {
            defer { resolving.remove(key) }
            do {
                let video = try await api.recipe(videoID: id)
                withAnimation {
                    let record = context.keptOrNew(video)
                    record.update(from: video)
                    record.plannedFor = Calendar.current.startOfDay(for: day)
                    record.plannedMeal = meal == .lunch ? Meal.lunch.rawValue : nil
                    let rest = MealNotes.removingLinks(notes[key] ?? "")
                    notes[key] = rest
                    MealNotes.set(rest, day: day, meal: meal)
                }
            } catch {
                if (error as? APIError) != nil { refusedIDs.insert(id) }
                failures[key] = (error as? APIError) != nil
                    ? "That video isn't a vegetarian recipe Foooood can show, so it stays as text."
                    : "Couldn't look that video up. It stays as text; try again later."
            }
        }
    }

    private func dayTitle(_ day: Date) -> String {
        if Calendar.current.isDateInToday(day) { return "Today" }
        if Calendar.current.isDateInTomorrow(day) { return "Tomorrow" }
        return day.formatted(.dateTime.weekday(.wide))
    }

    private func unplan(_ record: KeptRecipe) {
        withAnimation {
            record.plannedFor = nil
            record.plannedMeal = nil
            if record.isUnused { context.delete(record) }
        }
    }

    /// Plans from before today are done with.
    private func clearPastPlans() {
        let today = Calendar.current.startOfDay(for: .now)
        let past = kept.filter { ($0.plannedFor ?? .distantFuture) < today }
        for record in past { unplan(record) }
        notes = MealNotes.all.filter { $0.key >= MealNotes.dayString(.now) }
    }

    private func shopForWeek() {
        let stock = KitchenStock(inventory)
        var added = 0
        var atHome = 0
        for record in plannedThisWeek {
            guard let recipe = record.video?.recipe else { continue }
            for ingredient in recipe.ingredients where !ingredient.optional {
                if stock.isAtHome(ingredient.name) { atHome += 1; continue }
                let item = context.addToShoppingList(name: ingredient.name, quantity: ingredient.quantity,
                                                     unit: ingredient.unit, recipe: recipe.title)
                item?.haveIt = false
                added += 1
            }
        }
        withAnimation { shopped = (added, atHome) }
    }
}

/// The calendar button on a recipe: plan it for one of the next 7 days, or take it off the plan.
struct PlanMenu: View {
    let video: FeedVideo
    @Environment(\.modelContext) private var context
    @State private var record: KeptRecipe?

    var body: some View {
        Menu {
            ForEach(0..<7, id: \.self) { offset in
                let day = Calendar.current.date(byAdding: .day, value: offset, to: Calendar.current.startOfDay(for: .now)) ?? .now
                Button {
                    plan(day)
                } label: {
                    if let planned = record?.plannedFor, Calendar.current.isDate(planned, inSameDayAs: day) {
                        Label(title(offset, day), systemImage: "checkmark")
                    } else {
                        Text(title(offset, day))
                    }
                }
            }
            if record?.plannedFor != nil {
                Divider()
                Button("Remove From Plan", systemImage: "calendar.badge.minus", role: .destructive) { unplan() }
            }
        } label: {
            Label("Plan", systemImage: record?.plannedFor == nil ? "calendar.badge.plus" : "calendar.badge.checkmark")
        }
        .onAppear { record = context.kept(video.id) }
        .sensoryFeedback(.success, trigger: record?.plannedFor) { _, new in new != nil }
    }

    private func title(_ offset: Int, _ day: Date) -> String {
        switch offset {
        case 0: "Tonight"
        case 1: "Tomorrow"
        default: day.formatted(.dateTime.weekday(.wide))
        }
    }

    private func plan(_ day: Date) {
        let kept = record ?? context.keptOrNew(video)
        kept.update(from: video)
        kept.plannedFor = day
        kept.plannedMeal = nil // dinner
        record = kept
    }

    private func unplan() {
        guard let kept = record else { return }
        kept.plannedFor = nil
        if kept.isUnused {
            context.delete(kept)
            record = nil
        }
    }
}
