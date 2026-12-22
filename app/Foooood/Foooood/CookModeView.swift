//
//  CookModeView.swift
//  Foooood
//
//  Cook mode: one big page per step, swipe or tap Next. The screen stays on. A time written in a step
//  ("simmer 8 minutes") becomes a button that starts a timer; running timers stay at the top and ring even
//  when the phone is locked. The first page gathers the ingredients; the last one marks the dish cooked.
//

import SwiftUI

struct CookModeView: View {
    let title: String
    let ingredients: [Recipe.Ingredient]
    let steps: [String]
    let tint: Color
    let onCooked: () -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var timers = CookTimers.shared
    @State private var page: Int? = 0
    @State private var gathered: Set<Int> = []
    @ScaledMetric(relativeTo: .largeTitle) private var numeralSize: CGFloat = 84

    private var pageCount: Int { steps.count + 2 } // gather, steps…, done
    private var current: Int { page ?? 0 }
    private var isLastPage: Bool { current == pageCount - 1 }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if !timers.running.isEmpty { timerStrip }
                ScrollView(.horizontal) {
                    LazyHStack(spacing: 0) {
                        ForEach(0..<pageCount, id: \.self) { index in
                            pageView(index)
                                .containerRelativeFrame([.horizontal, .vertical])
                                .id(index)
                        }
                    }
                    .scrollTargetLayout()
                }
                .scrollTargetBehavior(.paging)
                .scrollPosition(id: $page)
                .scrollIndicators(.hidden)
                .frame(maxHeight: .infinity)

                if !isLastPage { footer }
            }
            .background(Theme.page)
            .navigationTitle(title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
            }
        }
        .tint(tint)
        .sensoryFeedback(.impact(weight: .light), trigger: page)
        #if os(iOS)
        .onAppear { UIApplication.shared.isIdleTimerDisabled = true }
        .onDisappear { UIApplication.shared.isIdleTimerDisabled = false }
        #endif
    }

    // MARK: Pages

    @ViewBuilder
    private func pageView(_ index: Int) -> some View {
        ScrollView {
            Group {
                if index == 0 {
                    gatherPage
                } else if index <= steps.count {
                    stepPage(index)
                } else {
                    donePage
                }
            }
            .padding(24)
            .frame(maxWidth: 640, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
    }

    private var gatherPage: some View {
        VStack(alignment: .leading, spacing: 16) {
            overline("Before you start")
            Text("Gather").dishTitle(.largeTitle)
            if ingredients.isEmpty {
                Text("The ingredients are in the video.").foregroundStyle(.secondary)
            }
            ForEach(Array(ingredients.enumerated()), id: \.offset) { index, ingredient in
                let done = gathered.contains(index)
                Button {
                    if done { gathered.remove(index) } else { gathered.insert(index) }
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Image(systemName: done ? "checkmark.circle.fill" : "circle")
                            .foregroundStyle(done ? AnyShapeStyle(Theme.herb) : AnyShapeStyle(.tertiary))
                            .contentTransition(.symbolEffect(.replace))
                        Text(ingredient.text)
                            .strikethrough(done)
                            .foregroundStyle(done ? .secondary : .primary)
                        Spacer(minLength: 0)
                    }
                    .font(.title3)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .sensoryFeedback(.selection, trigger: done)
                .accessibilityAddTraits(done ? .isSelected : [])
            }
        }
    }

    private func stepPage(_ number: Int) -> some View {
        let step = steps[number - 1]
        return VStack(alignment: .leading, spacing: 18) {
            overline("Step \(number) of \(steps.count)")
            Text("\(number)")
                .font(.system(size: numeralSize, weight: .bold, design: .serif))
                .foregroundStyle(tint)
                .accessibilityHidden(true)
            Text(step)
                .font(.title2.weight(.medium))
                .fixedSize(horizontal: false, vertical: true)
            ForEach(StepTimes.find(in: step), id: \.self) { time in
                Button {
                    timers.start("Step \(number) · \(time.label)", seconds: time.seconds, dish: title)
                } label: {
                    Label("Start \(time.label) timer", systemImage: "timer")
                        .fontWeight(.semibold)
                }
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.capsule)
                .controlSize(.large)
            }
        }
    }

    private var donePage: some View {
        VStack(spacing: 18) {
            Image(systemName: "frying.pan.fill")
                .font(.system(size: numeralSize * 0.8))
                .foregroundStyle(tint)
                .symbolEffect(.bounce, value: isLastPage)
                .padding(.top, 40)
            Text("Dinner's ready").dishTitle(.largeTitle)
            Text("Enjoy it. Mark it cooked so it rests out of Tonight's Top 10 for two weeks.")
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
            Button {
                onCooked()
                dismiss()
            } label: {
                Label("I Cooked This", systemImage: "checkmark")
                    .fontWeight(.semibold)
                    .frame(maxWidth: 320)
            }
            .buttonStyle(.borderedProminent)
            .buttonBorderShape(.capsule)
            .controlSize(.large)
            .sensoryFeedback(.success, trigger: isLastPage) { _, new in new }
            Button("Close Without Marking") { dismiss() }
        }
        .frame(maxWidth: .infinity)
    }

    private func overline(_ text: String) -> some View {
        Text(text.uppercased())
            .font(.caption.weight(.semibold))
            .tracking(1.3)
            .foregroundStyle(tint)
    }

    // MARK: Timers and footer

    private var timerStrip: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(timers.running) { timer in
                    TimelineView(.periodic(from: .now, by: 1)) { context in
                        let done = context.date >= timer.ends
                        HStack(spacing: 8) {
                            Image(systemName: done ? "bell.fill" : "timer")
                                .symbolEffect(.wiggle, isActive: done)
                            Text(timer.label).lineLimit(1)
                            if done {
                                Text("Done").fontWeight(.bold)
                            } else {
                                Text(timerInterval: context.date...max(context.date, timer.ends), countsDown: true)
                                    .monospacedDigit()
                                    .fontWeight(.bold)
                            }
                            Button("Stop", systemImage: "xmark.circle.fill") { withAnimation { timers.cancel(timer) } }
                                .labelStyle(.iconOnly)
                                .buttonStyle(.plain)
                                .foregroundStyle(done ? AnyShapeStyle(.white.opacity(0.8)) : AnyShapeStyle(.secondary))
                        }
                        .font(.subheadline)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .foregroundStyle(done ? AnyShapeStyle(.white) : AnyShapeStyle(.primary))
                        .background(done ? AnyShapeStyle(Theme.chili) : AnyShapeStyle(tint.opacity(0.15)), in: .capsule)
                        .sensoryFeedback(.warning, trigger: done) { _, new in new }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
        }
        .scrollIndicators(.hidden)
    }

    private var footer: some View {
        VStack(spacing: 10) {
            ProgressView(value: Double(current), total: Double(pageCount - 1))
            HStack(spacing: 10) {
                Button {
                    withAnimation { page = max(0, current - 1) }
                } label: {
                    Text("Back").frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .disabled(current == 0)
                Button {
                    withAnimation { page = min(pageCount - 1, current + 1) }
                } label: {
                    Text(current == 0 ? "Start" : current == steps.count ? "Finish" : "Next Step")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
            }
            .controlSize(.large)
            .buttonBorderShape(.capsule)
            .fontWeight(.semibold)
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
        .background(.bar)
    }
}

#Preview {
    CookModeView(title: "Kashmiri Dum Aloo", ingredients: FeedVideo.sampleRecipe.ingredients,
                 steps: FeedVideo.sampleRecipe.steps, tint: Theme.saffron, onCooked: {})
}
