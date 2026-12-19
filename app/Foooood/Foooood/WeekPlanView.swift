//
//  WeekPlanView.swift
//  Foooood
//
//  The week plan: dinners picked for the next 7 days (from a recipe's calendar button). "Shop for the Week" puts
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

    private var days: [Date] {
        let today = Calendar.current.startOfDay(for: .now)
        return (0..<7).compactMap { Calendar.current.date(byAdding: .day, value: $0, to: today) }
    }

    private func planned(on day: Date) -> [KeptRecipe] {
        kept.filter { $0.plannedFor.map { Calendar.current.isDate($0, inSameDayAs: day) } ?? false }
    }

    private var plannedThisWeek: [KeptRecipe] { days.flatMap(planned(on:)) }

    var body: some View {
        NavigationStack {
            List {
                Masthead(leading: "The week ahead", trailing: "\(plannedThisWeek.count) planned")
                    .mastheadRow()
                ForEach(days, id: \.self) { day in
                    Section {
                        let dishes = planned(on: day)
                        if dishes.isEmpty {
                            Text("Nothing planned")
                                .foregroundStyle(.tertiary)
                        }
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
                            }
                        }
                    } header: {
                        SectionHeading(title: dayTitle(day), color: Theme.saffron)
                    }
                }
                Section {
                } footer: {
                    Text("Plan a dinner from any recipe: tap \(Image(systemName: "calendar.badge.plus")) at the top of the recipe.")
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
        }
    }

    private func dayTitle(_ day: Date) -> String {
        if Calendar.current.isDateInToday(day) { return "Tonight" }
        if Calendar.current.isDateInTomorrow(day) { return "Tomorrow" }
        return day.formatted(.dateTime.weekday(.wide))
    }

    private func unplan(_ record: KeptRecipe) {
        withAnimation {
            record.plannedFor = nil
            if record.isUnused { context.delete(record) }
        }
    }

    /// Plans from before today are done with.
    private func clearPastPlans() {
        let today = Calendar.current.startOfDay(for: .now)
        let past = kept.filter { ($0.plannedFor ?? .distantFuture) < today }
        for record in past { unplan(record) }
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
