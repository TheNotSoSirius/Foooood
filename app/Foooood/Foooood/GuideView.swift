//
//  GuideView.swift
//  Foooood
//
//  The guide for first-time users: a tour over the real app. Each step opens the screen it talks about, lights up
//  the part it means and explains it on a card with Back, Next and Skip. It starts by itself once, right after a
//  device joins or creates a household; "App Guide" (Tonight's ⋯ menu, the Mac's Help menu) plays it again.
//

import SwiftUI

/// A part of the app the guide can light up.
enum GuideTarget: Hashable {
    case firstDish, chips, barButtons, list, atHome, staples, shopping
}

struct GuideStep: Identifiable {
    /// An icon with what it does ("🔍 Find any recipe").
    struct Hint: Identifiable {
        let symbol: String
        let text: String
        var id: String { symbol }
    }

    let id: String
    let tab: AppRouter.Tab
    var kitchen: KitchenSection?
    var target: GuideTarget?
    let symbol: String
    let title: String
    let text: String
    var hints: [Hint] = []

    static let all: [GuideStep] = [
        GuideStep(id: "welcome", tab: .tonight, symbol: "hand.wave", title: "Welcome to Foooood",
                  text: "Here's a quick walk through the app: what to cook, what you have at home, and where to buy the rest. It takes about a minute."),
        GuideStep(id: "dishes", tab: .tonight, target: .firstDish, symbol: "fork.knife", title: "Dinner ideas for tonight",
                  text: "New recipes from the channels you follow, with the best dinners first. Every dish is vegetarian or made with eggs."),
        GuideStep(id: "recipe", tab: .tonight, target: .firstDish, symbol: "book", title: "Open a dish to cook it",
                  text: "You'll find the ingredients and, when the cook wrote them down, the steps.",
                  hints: [.init(symbol: "cart.badge.plus", text: "Add to List puts what you're missing on your shopping list"),
                          .init(symbol: "flame", text: "Start Cooking shows one step at a time, with timers"),
                          .init(symbol: "play.fill", text: "Watch opens the video on YouTube")]),
        GuideStep(id: "chips", tab: .tonight, target: .chips, symbol: "line.3.horizontal.decrease", title: "Narrow it down",
                  text: "Tap a chip to see only some of the dishes, like the Top 10. Channels is where you follow new cooks or stop following one."),
        GuideStep(id: "buttons", tab: .tonight, target: .barButtons, symbol: "ellipsis.circle", title: "The buttons at the top",
                  text: "They're always there on Tonight:",
                  hints: [.init(symbol: "magnifyingglass", text: "Find a recipe for any dish or ingredient"),
                          .init(symbol: "arrow.clockwise", text: "Check your channels for new videos"),
                          .init(symbol: "calendar", text: "Plan lunches and dinners for the week"),
                          .init(symbol: "ellipsis.circle", text: "Favorites, Preferences and Household")]),
        GuideStep(id: "list", tab: .kitchen, kitchen: .list, target: .list, symbol: "checklist", title: "Your shopping list",
                  text: "Type what you need, or add it from a recipe. Check things off as you shop and they move to At Home.",
                  hints: [.init(symbol: "map", text: "Where to Buy finds the cheapest stores for your list")]),
        GuideStep(id: "home", tab: .kitchen, kitchen: .pantry, target: .atHome, symbol: "refrigerator", title: "What you have at home",
                  text: "Each item gets a use-by date, and Foooood can remind you before it goes bad. Swipe an item when you've used it up."),
        GuideStep(id: "staples", tab: .kitchen, kitchen: .staples, target: .staples, symbol: "basket", title: "Things you always keep",
                  text: "Rice, onions, milk: list your basics here. When some run out, one tap puts them all on your shopping list."),
        GuideStep(id: "shopping", tab: .shopping, target: .shopping, symbol: "cart", title: "Compare store prices",
                  text: "Browse groceries and see which store has each one for less. Tap + to add it to your list. The menus at the top pick a category or a store."),
        GuideStep(id: "done", tab: .tonight, symbol: "checkmark.seal", title: "You're all set", text: Self.replay),
    ]

    private static var replay: String {
        #if os(macOS)
        "Pick something to cook tonight. To see this again, choose App Guide from the ⋯ menu here or from the Help menu."
        #else
        "Pick something to cook tonight. To see this again, choose App Guide from the ⋯ menu at the top of this screen."
        #endif
    }
}

/// Which step of the guide is showing, and where the parts it points at are on screen.
@Observable
final class AppGuide {
    static let shared = AppGuide()
    private static let pendingKey = "guide.pending"
    private static let seenKey = "guide.seen"

    /// Nil: the guide isn't showing.
    private(set) var index: Int?
    private var frames: [GuideTarget: CGRect] = [:]
    private var onScreen: Set<GuideTarget> = []
    @ObservationIgnored private var kitchenBefore: String?

    var step: GuideStep? { index.map { GuideStep.all[$0] } }
    var isFirst: Bool { index == 0 }
    var isLast: Bool { index == GuideStep.all.count - 1 }

    /// This device just finished setting up: show the guide when the app appears (kept, in case the app closes first).
    func setUpFinished() {
        guard !UserDefaults.standard.bool(forKey: Self.seenKey) else { return }
        UserDefaults.standard.set(true, forKey: Self.pendingKey)
    }

    func startIfPending() {
        if UserDefaults.standard.bool(forKey: Self.pendingKey) { start() }
    }

    func start() {
        guard index == nil else { return }
        kitchenBefore = UserDefaults.standard.string(forKey: KitchenSection.storageKey)
        go(to: 0)
    }

    func next() {
        guard let index else { return }
        if isLast { finish() } else { go(to: index + 1) }
    }

    func back() {
        if let index, index > 0 { go(to: index - 1) }
    }

    /// Done or skipped: back to Tonight, with Kitchen on the part it was on before.
    func finish() {
        guard index != nil else { return }
        index = nil
        UserDefaults.standard.set(false, forKey: Self.pendingKey)
        UserDefaults.standard.set(true, forKey: Self.seenKey)
        UserDefaults.standard.set(kitchenBefore ?? KitchenSection.list.rawValue, forKey: KitchenSection.storageKey)
        AppRouter.shared.tab = .tonight
    }

    private func go(to index: Int) {
        let step = GuideStep.all[index]
        if let kitchen = step.kitchen { AppRouter.shared.openKitchen(kitchen) } else { AppRouter.shared.tab = step.tab }
        self.index = index
    }

    // MARK: Where things are

    /// The current step's target, if it's really on screen (an empty Tonight has no dish to point at).
    var spotlight: CGRect? {
        guard let step, let target = step.target, AppRouter.shared.tab == step.tab, onScreen.contains(target) else { return nil }
        return frames[target]
    }

    fileprivate func moved(_ target: GuideTarget, to frame: CGRect) { frames[target] = frame }
    fileprivate func shown(_ target: GuideTarget, _ visible: Bool) {
        if visible { onScreen.insert(target) } else { onScreen.remove(target) }
    }
}

extension View {
    /// Lets the guide light this view up. Nil: not a target (say, every card but the first).
    @ViewBuilder
    func guideTarget(_ target: GuideTarget?) -> some View {
        if let target {
            onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { AppGuide.shared.moved(target, to: $0) }
                .onAppear { AppGuide.shared.shown(target, true) }
                .onDisappear { AppGuide.shared.shown(target, false) }
        } else {
            self
        }
    }

    /// The guide, over the whole app.
    func appGuide() -> some View {
        accessibilityHidden(AppGuide.shared.step != nil)
            .overlay { if AppGuide.shared.step != nil { GuideOverlay().transition(.opacity) } }
            .animation(.easeInOut(duration: 0.25), value: AppGuide.shared.step == nil)
            .onAppear { AppGuide.shared.startIfPending() }
    }
}

private struct GuideOverlay: View {
    private var guide: AppGuide { .shared }
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .title3) private var iconWidth = 32.0
    @AccessibilityFocusState private var titleFocused: Bool

    var body: some View {
        GeometryReader { outer in
            let origin = outer.frame(in: .global).origin
            let hole = spotlight(in: outer.size, origin: origin)
            let cardOnTop = hole.map { $0.midY > outer.size.height / 2 } ?? false
            ZStack {
                dim(hole)
                if let step = guide.step {
                    card(step)
                        .frame(maxWidth: 440)
                        .padding(16)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: cardOnTop ? .top : .bottom)
                }
            }
            .animation(reduceMotion ? nil : .smooth(duration: 0.35), value: hole)
            .animation(reduceMotion ? nil : .smooth(duration: 0.35), value: guide.index)
        }
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape) { guide.finish() }
        .onAppear { titleFocused = true }
        .onChange(of: guide.index) { titleFocused = true }
        .sensoryFeedback(.selection, trigger: guide.index)
    }

    /// The target in this view's own coordinates, kept inside the screen and short enough to leave room for the card.
    private func spotlight(in size: CGSize, origin: CGPoint) -> CGRect? {
        #if os(iOS)
        // The bar's buttons belong to the system bar, which doesn't report where they are: they sit in the top right
        // corner, right under the status bar. (On the Mac they're in the window's toolbar, which the guide never dims.)
        if guide.step?.target == .barButtons {
            return CGRect(x: size.width - 236, y: -2, width: 226, height: 52)
        }
        #endif
        guard var rect = guide.spotlight?.offsetBy(dx: -origin.x, dy: -origin.y) else { return nil }
        rect = rect.insetBy(dx: -6, dy: -6).intersection(CGRect(origin: .zero, size: size).insetBy(dx: 6, dy: 0))
        guard !rect.isNull, rect.width > 20, rect.height > 20 else { return nil }
        #if os(macOS)
        let tallest = 0.56 // the card is shorter on the Mac
        #else
        let tallest = 0.46
        #endif
        rect.size.height = min(rect.height, size.height * tallest)
        return rect
    }

    private func dim(_ hole: CGRect?) -> some View {
        ZStack {
            Color.black.opacity(0.55)
                .ignoresSafeArea()
            if let hole {
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .frame(width: hole.width, height: hole.height)
                    .position(x: hole.midX, y: hole.midY)
                    .blendMode(.destinationOut)
            }
        }
        .compositingGroup()
        .overlay {
            if let hole {
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .strokeBorder(Theme.saffron, lineWidth: 2)
                    .frame(width: hole.width, height: hole.height)
                    .position(x: hole.midX, y: hole.midY)
            }
        }
        // Nothing underneath reacts while the guide talks about it.
        .contentShape(.rect)
        .onTapGesture {}
        .accessibilityHidden(true)
    }

    private func card(_ step: GuideStep) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("\((guide.index ?? 0) + 1) of \(GuideStep.all.count)")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
                Spacer()
                if !guide.isLast {
                    Button("Skip") { guide.finish() }
                        .buttonStyle(.borderless)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .keyboardShortcut(.cancelAction)
                        .accessibilityLabel("Skip the guide")
                }
            }
            // Scrolls only when the text is too big to fit (large text sizes).
            ViewThatFits(in: .vertical) {
                words(step)
                ScrollView { words(step) }
            }
            HStack(spacing: 10) {
                if !guide.isFirst {
                    Button { guide.back() } label: { Text("Back").frame(maxWidth: .infinity) }
                        .buttonStyle(.bordered)
                }
                Button { guide.next() } label: {
                    Text(guide.isFirst ? "Show Me Around" : guide.isLast ? "Done" : "Next")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .tint(Theme.saffron)
                .keyboardShortcut(.defaultAction)
            }
            .controlSize(.large)
            .buttonBorderShape(.capsule)
            .fontWeight(.semibold)
        }
        .padding(20)
        .background(Theme.card, in: .rect(cornerRadius: 28, style: .continuous))
        .shadow(color: .black.opacity(0.25), radius: 20, y: 6)
    }

    private func words(_ step: GuideStep) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                Image(systemName: step.symbol)
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(Theme.saffron)
                    .frame(width: iconWidth)
                    .accessibilityHidden(true)
                Text(step.title)
                    .dishTitle(.title2)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityFocused($titleFocused)
            }
            Text(step.text)
                .fixedSize(horizontal: false, vertical: true)
            ForEach(step.hints) { hint in
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Image(systemName: hint.symbol)
                        .foregroundStyle(Theme.saffron)
                        .frame(width: iconWidth)
                        .accessibilityHidden(true)
                    Text(hint.text)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .font(.subheadline)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
