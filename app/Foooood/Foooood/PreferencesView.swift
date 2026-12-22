//
//  PreferencesView.swift
//  Foooood
//
//  Weeknight cook time, ingredients to never show, and favorite regional styles.
//  A sheet from Tonight on iPhone; also the Settings window (⌘,) on the Mac.
//

import SwiftUI

struct PreferencesView: View {
    private var prefs: PreferencesStore { .shared }
    @Environment(\.dismiss) private var dismiss
    @State private var newDislike = ""
    @FocusState private var addingFocused: Bool
    var showsDoneButton = true

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Weeknight cook time", selection: Binding(
                        get: { prefs.maxMinutes },
                        set: { prefs.setMaxMinutes($0) }
                    )) {
                        ForEach(PreferencesStore.timeChoices, id: \.self) { minutes in
                            Text(minutes == 0 ? "Any length" : "Up to \(minutes) min").tag(minutes)
                        }
                    }
                } footer: {
                    Text("Longer dishes won't be chosen for Tonight's Top 10. They still appear in the list.")
                }

                Section {
                    ForEach(prefs.dislikes, id: \.self) { word in
                        HStack {
                            Text(word.capitalized)
                            Spacer()
                            #if os(macOS)
                            Button("Remove", systemImage: "minus.circle") { prefs.removeDislike(word) }
                                .labelStyle(.iconOnly)
                                .buttonStyle(.borderless)
                            #endif
                        }
                    }
                    .onDelete { prefs.removeDislikes(at: $0) }

                    let typed = newDislike.trimmingCharacters(in: .whitespaces)
                    let suggestions = addingFocused && !typed.isEmpty ? Autocomplete.ingredients(typed, exclude: Set(prefs.dislikes)) : []
                    HStack {
                        TextField("Add an ingredient, like mushroom", text: $newDislike)
                            .focused($addingFocused)
                            .submitLabel(.done)
                            .autocorrectionDisabled()
                            #if os(iOS)
                            .textInputAutocapitalization(.never)
                            #endif
                            .macSuggestions(suggestions)
                            .onSubmit(add)
                        Button("Add", action: add)
                            .disabled(newDislike.trimmingCharacters(in: .whitespaces).count < 2)
                    }
                    #if os(iOS)
                    if !suggestions.isEmpty {
                        SuggestionChips(suggestions: suggestions) { picked in
                            newDislike = picked
                            add()
                        }
                    }
                    #endif
                } header: {
                    Text("Never Show Me")
                } footer: {
                    Text("Recipes using these are hidden everywhere: Tonight, Top 10 and Search. Other names count too, so karela also hides bitter gourd, and onion hides pyaz.")
                }

                TopChannelSection()

                Section {
                    ForEach(PreferencesStore.allRegions, id: \.self) { region in
                        Toggle(region, isOn: Binding(
                            get: { prefs.regions.contains(region) },
                            set: { _ in prefs.toggleRegion(region) }
                        ))
                    }
                } header: {
                    Text("Regions I Like")
                } footer: {
                    Text("Dishes in these styles get a boost in Tonight's Top 10.")
                }

                Section {
                    NavigationLink {
                        HouseholdView()
                    } label: {
                        LabeledContent {
                            Text(HouseholdStore.shared.household?.name ?? "Not set up")
                        } label: {
                            Label("Household", systemImage: "house.and.flag")
                        }
                    }
                    NavigationLink {
                        SyncView()
                    } label: {
                        LabeledContent {
                            Text(SyncEngine.shared.isOn ? "On" : "Off")
                        } label: {
                            Label("Sync iPhone & Mac", systemImage: "arrow.triangle.2.circlepath")
                        }
                    }
                } footer: {
                    Text("Keeps your list, At Home, saved recipes and spending the same on both devices.")
                }
            }
            .formStyle(.grouped)
            .navigationTitle("Preferences")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                if showsDoneButton {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { dismiss() }
                    }
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 520)
        #endif
    }

    private func add() {
        let word = newDislike
        if prefs.addDislike(word) {
            Autocomplete.recordUse(word)
            newDislike = ""
        }
        addingFocused = true
    }
}

#Preview {
    PreferencesView()
        .environment(PreferencesStore(defaults: UserDefaults(suiteName: "preview")!))
}

/// Preferences › Top Channel: the household's own (households, 2026-12-22). First in Search and the Top 10.
struct TopChannelSection: View {
    @State private var channels: [ChannelInfo] = []
    private var favorites: FavoritesStore { .shared }
    private let api = APIClient()

    var body: some View {
        Section {
            Picker(selection: Binding(
                get: { favorites.top ?? "" },
                set: { id in
                    let name = channels.first { $0.id == id }?.name ?? favorites.topName
                    favorites.setTop(id.isEmpty ? nil : id, name: name)
                }
            )) {
                Text("None").tag("")
                // The current one stays listed even before the channel list loads.
                if let top = favorites.top, !channels.contains(where: { $0.id == top }) {
                    Text(favorites.topName ?? "Current channel").tag(top)
                }
                ForEach(channels.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }) { c in
                    Text(c.name).tag(c.id)
                }
            } label: {
                Label("Top Channel", systemImage: "crown")
            }
        } footer: {
            Text("Its best match comes first in Search, and it leads Tonight's Top 10. Pick from the channels you follow.")
        }
        .task { if let found = try? await api.channels() { channels = found } }
    }
}

