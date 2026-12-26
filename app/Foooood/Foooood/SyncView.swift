//
//  SyncView.swift
//  Foooood
//
//  Preferences › Sync iPhone & Mac: turn sync on with a new key, or join with the key from the other device;
//  send the key by AirDrop, Messages to yourself, a QR code or copy-paste; see when it last synced.
//

import CoreImage.CIFilterBuiltins
import SwiftData
import Charts
import SwiftUI

struct SyncView: View {
    var prefilledKey: String? = nil
    @Environment(\.modelContext) private var context
    @State private var engine = SyncEngine.shared
    @State private var entered = ""
    @State private var badKey = false
    @State private var confirmOff = false
    @State private var showKey = false

    var body: some View {
        Form {
            if engine.isOn {
                onSections
            } else {
                offSections
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Sync iPhone & Mac")
        .onAppear { if let prefilledKey { entered = prefilledKey } }
    }

    // MARK: Off

    @ViewBuilder
    private var offSections: some View {
        Section {
            Button {
                _ = engine.startNew()
                showKey = true
                Task { await engine.sync(context) }
            } label: {
                Label("Turn On Sync With a New Key", systemImage: "key")
            }
        } header: {
            Text("First device")
        } footer: {
            Text("Do this on one device. Then send its key to the other one.")
        }
        Section {
            TextField("Paste the sync key", text: $entered, axis: .vertical)
                .font(.body.monospaced())
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
            Button("Join") {
                if engine.join(entered) {
                    badKey = false
                    Task { await engine.sync(context) }
                } else {
                    badKey = true
                }
            }
            .disabled(entered.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        } header: {
            Text("Other device")
        } footer: {
            if badKey {
                Text("That isn't a Foooood sync key. Copy the whole key, or open the link you sent yourself.")
                    .foregroundStyle(Theme.chili)
            } else {
                Text("Both devices' lists, At Home, saved recipes and spending are combined; nothing is lost.")
            }
        }
        Section {
        } footer: {
            Text("Everything is encrypted on your device with this key before it's sent. Foooood's server can't read it, and nobody without the key can get it.")
        }
    }

    // MARK: On

    @ViewBuilder
    private var onSections: some View {
        Section {
            LabeledContent("Status") {
                switch engine.status {
                case .syncing:
                    ProgressView().controlSize(.small)
                case .failed(let message):
                    Text(message).foregroundStyle(Theme.chili)
                default:
                    if let last = engine.lastSync {
                        Text("Synced \(last.formatted(.relative(presentation: .named)))")
                    } else {
                        Text("Not yet synced")
                    }
                }
            }
            Button("Sync Now", systemImage: "arrow.triangle.2.circlepath") {
                Task { await engine.sync(context) }
            }
            .disabled(engine.status == .syncing)
        } footer: {
            Text("Syncs when the app opens, a few seconds after a change, and about every minute while it's open.")
        }

        if let key = engine.keyText {
            Section {
                DisclosureGroup("Show Sync Key", isExpanded: $showKey) {
                    if let qr = qrCode(link(key)) {
                        Image(decorative: qr, scale: 1)
                            .interpolation(.none)
                            .resizable()
                            .scaledToFit()
                            .frame(maxWidth: 200)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 6)
                    }
                    Text(key)
                        .font(.callout.monospaced())
                        .textSelection(.enabled)
                    ShareLink(item: link(key), subject: Text("Foooood sync key"), message: Text("Open this on your other device to sync Foooood.")) {
                        Label("Send to My Other Device", systemImage: "square.and.arrow.up")
                    }
                    Button("Copy Key", systemImage: "doc.on.doc") { copy(key) }
                }
            } header: {
                Text("Add another device")
            } footer: {
                Text("On the other device: open the link, or go to Preferences › Sync iPhone & Mac and paste the key. Keep it private, like a password.")
            }
        }

        Section {
            Button("Turn Off Sync on This Device", role: .destructive) { confirmOff = true }
                .confirmationDialog("Turn off sync here?", isPresented: $confirmOff, titleVisibility: .visible) {
                    Button("Turn Off", role: .destructive) { engine.turnOff() }
                } message: {
                    Text("Everything stays on this device; it just stops syncing. Turn it on again with the same key to rejoin.")
                }
        }
    }

    private func link(_ key: String) -> URL {
        URL(string: "foooood://sync?key=\(key)") ?? URL(string: "foooood://sync")!
    }

    private func qrCode(_ url: URL) -> CGImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(url.absoluteString.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)) else { return nil }
        return CIContext().createCGImage(output, from: output.extent)
    }

    private func copy(_ text: String) {
        #if os(iOS)
        UIPasteboard.general.string = text
        #else
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        #endif
    }
}

// MARK: - Household (Phase 5, step 1, 2026-12-22)

/// Household as a sheet (from Tonight's ⋯ menu).
struct HouseholdSheet: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            HouseholdView()
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                #endif
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                }
        }
        #if os(macOS)
        .frame(minWidth: 460, minHeight: 560)
        #endif
    }
}

/// ⋯ › Household on Tonight, and Foooood ▸ Household… in the Mac's menu bar: join one (with an invite, or as another device of a household), or manage yours:
/// devices, adding a device, inviting households (owner), leaving and deleting.
struct HouseholdView: View {
    @State private var store = HouseholdStore.shared
    @State private var info: HouseholdInfo?
    @State private var error: String?
    @State private var deviceCode: CodeResponse?
    @State private var householdInvite: CodeResponse?
    @State private var confirmLeave = false
    @State private var confirmDelete = false
    @State private var removing: HouseholdInfo.Invited?
    @State private var renaming: HouseholdInfo.Device?
    @State private var newDeviceName = ""
    @State private var busy = false

    var body: some View {
        Form {
            if store.isMember {
                memberSections
            } else {
                JoinHouseholdSections()
            }
            if let error {
                Section { Text(error).foregroundStyle(Theme.chili) }
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Household")
        .alert("Rename Device", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }), presenting: renaming) { device in
            TextField("Name", text: $newDeviceName)
            Button("Cancel", role: .cancel) {}
            Button("Save") {
                let name = newDeviceName.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !name.isEmpty, name != device.name else { return }
                act { try await store.rename(deviceID: device.id, to: name) }
            }
        } message: { _ in
            Text("Everyone in your household sees this name.")
        }
        .task(id: store.isMember) { await reload() }
        // While a device code is showing, look for the new device's request every few seconds.
        .task(id: deviceCode?.code) {
            guard deviceCode != nil else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(3))
                await reload()
            }
        }
    }

    /// The main device (the household's first) adds and removes devices.
    private var canAddDevices: Bool { info?.canAddDevices == true }

    private func reload() async {
        guard store.isMember else { return }
        do {
            info = try await store.info()
            error = nil
        } catch let e as APIError {
            if case .server(let message) = e, message.contains("isn't part of a household") { store.forget() }
            error = e.localizedDescription
        } catch {
            if !error.isCancellation { self.error = error.localizedDescription }
        }
    }

    private func act(_ work: @escaping () async throws -> Void) {
        Task {
            busy = true
            defer { busy = false }
            do {
                try await work()
                error = nil
                await reload()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    /// A Mac or an iPhone, going by the name; this device knows what it is, whatever it's called.
    private static func symbol(_ device: HouseholdInfo.Device) -> String {
        if device.thisDevice {
            #if os(macOS)
            return "laptopcomputer"
            #else
            return "iphone"
            #endif
        }
        if device.name.localizedCaseInsensitiveContains("mac") { return "laptopcomputer" }
        return device.name.localizedCaseInsensitiveContains("phone") ? "iphone" : "laptopcomputer.and.iphone"
    }

    @ViewBuilder
    private var memberSections: some View {
        Section {
            LabeledContent("Name", value: store.household?.name ?? "")
            if let zip = store.household?.zip { LabeledContent("ZIP", value: zip) }
            if store.household?.isAdmin == true { LabeledContent("Role", value: "Owner") }
        } header: {
            Text("Your Household")
        } footer: {
            Text("Everyone's devices here share the shopping list, At Home, Staples, saved recipes and preferences. The home address stays on your devices; Foooood's server keeps only the ZIP.")
        }

        if let pending = info?.pending, !pending.isEmpty, canAddDevices {
            Section {
                ForEach(pending) { request in
                    VStack(alignment: .leading, spacing: 8) {
                        Text("“\(request.deviceName)” wants to join").font(.headline)
                        Text("Approve only if it shows \(request.checkNumber).")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                        Text(request.checkNumber)
                            .font(.system(.title, design: .rounded).weight(.bold).monospacedDigit())
                            .foregroundStyle(Theme.saffron)
                        HStack {
                            Button("Approve") { act { try await store.approve(request); deviceCode = nil } }
                                .buttonStyle(.borderedProminent)
                            Button("Deny", role: .destructive) { act { try await store.deny(request) } }
                                .buttonStyle(.bordered)
                        }
                        .disabled(busy)
                    }
                    .padding(.vertical, 4)
                }
            } header: {
                Text("Waiting for Approval")
            }
        }

        Section {
            ForEach(info?.devices ?? []) { device in
                HStack {
                    Label(device.name, systemImage: Self.symbol(device))
                    if device.isPrimary == true {
                        Text("Main")
                            .font(.caption2.weight(.semibold))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Theme.saffron.opacity(0.16), in: .capsule)
                            .foregroundStyle(Theme.saffron)
                    }
                    Spacer()
                    if device.thisDevice {
                        Text("This device").font(.caption).foregroundStyle(.secondary)
                    }
                    if device.thisDevice || canAddDevices {
                        Menu("Manage \(device.name)", systemImage: "ellipsis.circle") {
                            Button("Rename…", systemImage: "pencil") {
                                newDeviceName = device.name
                                renaming = device
                            }
                            if !device.thisDevice {
                                Button("Remove", systemImage: "trash", role: .destructive) { act { try await store.remove(deviceID: device.id) } }
                            }
                        }
                        .labelStyle(.iconOnly)
                        .menuIndicator(.hidden)
                        .disabled(busy)
                    }
                }
            }
            // Only the main device adds devices (owner, 2026-12-22).
            if canAddDevices, let deviceCode {
                VStack(alignment: .leading, spacing: 6) {
                    Text("On the new device: open Foooood, tap Add to My Household, and enter")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    Text(deviceCode.code.chunked)
                        .font(.system(.largeTitle, design: .rounded).weight(.bold).monospacedDigit())
                        .textSelection(.enabled)
                    Text("Works once, for 24 hours. Its request shows up here; approve it when the 4-digit numbers match.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    ShareLink(item: HouseholdStore.deviceInviteMessage(
                                code: deviceCode.code,
                                household: store.household?.name ?? "our household",
                                approver: info?.devices.first(where: \.thisDevice)?.name ?? HouseholdStore.defaultDeviceName),
                              subject: Text("Join our household on Foooood")) {
                        Label("Send", systemImage: "square.and.arrow.up")
                    }
                }
                .padding(.vertical, 4)
            } else if canAddDevices {
                Button("Add a Device", systemImage: "plus.circle") {
                    act { deviceCode = try await store.newDeviceCode() }
                }
                .disabled(busy)
            }
        } header: {
            Text("Devices")
        } footer: {
            if !canAddDevices, info != nil {
                Text("Only \(info?.primaryDevice ?? "your household's main device") can add or remove devices, or rename the others.")
            }
        }

        if info?.canInviteHouseholds == true {
            Section {
                if let householdInvite {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(householdInvite.code)
                            .font(.system(.title, design: .monospaced).weight(.bold))
                            .textSelection(.enabled)
                        Text("Send this to them. In Foooood they tap I Have an Invite Code. Works once, for 7 days.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        ShareLink(item: HouseholdStore.inviteMessage(code: householdInvite.code, from: store.household?.name),
                                  subject: Text("Create your household on Foooood")) {
                            Label("Send", systemImage: "square.and.arrow.up")
                        }
                    }
                    .padding(.vertical, 4)
                } else {
                    Button("Invite a Household", systemImage: "envelope") {
                        act { householdInvite = try await store.newHouseholdInvite() }
                    }
                    .disabled(busy)
                }
                ForEach(info?.invited ?? []) { other in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(other.name)
                            Text([other.zip, "\(other.devices) device\(other.devices == 1 ? "" : "s")", other.status == "paused" ? "paused" : nil]
                                .compactMap { $0 }.joined(separator: " · "))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        Menu("Manage", systemImage: "ellipsis.circle") {
                            Button(other.status == "paused" ? "Resume" : "Pause",
                                   systemImage: other.status == "paused" ? "play.circle" : "pause.circle") {
                                act { try await store.pause(householdID: other.id, paused: other.status != "paused") }
                            }
                            Button("Remove Household…", systemImage: "trash", role: .destructive) { removing = other }
                        }
                        .labelStyle(.iconOnly)
                        .menuIndicator(.hidden)
                    }
                }
                NavigationLink {
                    UsageView()
                } label: {
                    Label("Usage", systemImage: "gauge.with.dots.needle.67percent")
                }
            } header: {
                Text("Invited Households")
            } footer: {
                Text("Foooood is invite-only. Each household has fixed daily limits for price checks, searches and receipt scans.")
            }
        }

        Section {
            Button("Leave Household", role: .destructive) { confirmLeave = true }
            Button("Delete Household…", role: .destructive) { confirmDelete = true }
        } footer: {
            Text("Leaving keeps this device's lists but stops syncing. Deleting removes the household and its synced data for everyone in it.")
        }
        .confirmationDialog("Leave this household?", isPresented: $confirmLeave) {
            Button("Leave", role: .destructive) { act { try await store.leave() } }
        } message: {
            Text("This device keeps its lists but stops syncing with the others. If it's the last device, the household is deleted.")
        }
        .confirmationDialog("Delete the household for everyone?", isPresented: $confirmDelete) {
            Button("Delete Household", role: .destructive) { act { try await store.deleteHousehold() } }
        } message: {
            Text("Every device is removed and the synced lists are erased from Foooood's server. This can't be undone.")
        }
        .confirmationDialog("Remove \(removing?.name ?? "this household")?", isPresented: Binding(
            get: { removing != nil }, set: { if !$0 { removing = nil } })) {
            Button("Remove Household", role: .destructive) {
                if let other = removing { act { try await store.removeInvited(householdID: other.id) } }
            }
        } message: {
            Text("Their devices lose access and their synced data is erased from the server.")
        }
    }
}

/// Not in a household yet: join with an invite (a new household), or add this device to an existing one.
struct JoinHouseholdSections: View {
    @State private var store = HouseholdStore.shared
    @State private var mode: Int
    /// The welcome screen picks the way in with its own buttons, so it hides the switch.
    var showsPicker = true
    @State private var code = ""
    @State private var name = ""
    @State private var address = ""
    @State private var deviceName = HouseholdStore.defaultDeviceName
    @State private var busy = false
    @State private var error: String?
    @State private var request: (id: String, check: String)?
    @State private var waitNote: String?

    init(startMode: Int = 0, showsPicker: Bool = true) {
        _mode = State(initialValue: startMode)
        self.showsPicker = showsPicker
    }

    var body: some View {
        if showsPicker {
            joinPicker
        }
        joinFields
    }

    private var joinPicker: some View {
        Section {
            Picker("Join", selection: $mode) {
                Text("Create a Household").tag(0)
                Text("Add This Device").tag(1)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
        } footer: {
            Text(mode == 0
                 ? "Creates a new household for your home, with the invite code you were sent."
                 : "Your household already uses Foooood: on one of its devices, open Household › Add a Device for a 6-digit code.")
        }
    }

    @ViewBuilder
    private var joinFields: some View {
        if mode == 0 {
            Section {
                TextField("Invite code (ABCD-EFGH)", text: $code)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.characters)
                    #endif
                TextField("Household name, like The Smiths", text: $name)
                TextField("Home address (street, city, state, ZIP)", text: $address, axis: .vertical)
                    .lineLimit(1...3)
                    #if os(iOS)
                    .textContentType(.fullStreetAddress)
                    #endif
                TextField("This device's name", text: $deviceName)
                Button {
                    Task { await joinWithInvite() }
                } label: {
                    if busy { ProgressView() } else { Text("Create Household") }
                }
                .disabled(busy || code.count < 8 || name.trimmingCharacters(in: .whitespaces).isEmpty || address.count < 8)
            } footer: {
                Text("The address is checked once with the US Census Bureau so one home has one household. It stays on your devices; Foooood keeps only the ZIP.")
            }
        } else if let request {
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    Text("On the other device, approve the request that shows")
                        .foregroundStyle(.secondary)
                    Text(request.check)
                        .font(.system(.largeTitle, design: .rounded).weight(.bold).monospacedDigit())
                        .foregroundStyle(Theme.saffron)
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(waitNote ?? "Waiting for approval…").foregroundStyle(.secondary)
                    }
                }
                .padding(.vertical, 4)
                Button("Cancel", role: .cancel) { self.request = nil }
            }
            .task(id: request.id) { await waitForApproval(request.id) }
        } else {
            Section {
                TextField("6-digit code", text: $code)
                    #if os(iOS)
                    .keyboardType(.numberPad)
                    #endif
                TextField("This device's name", text: $deviceName)
                Button {
                    Task { await askToJoin() }
                } label: {
                    if busy { ProgressView() } else { Text("Ask to Join") }
                }
                .disabled(busy || code.filter(\.isNumber).count != 6)
            } footer: {
                Text("This device's lists are replaced by the household's once it joins.")
            }
        }
        if let error {
            Section { Text(error).foregroundStyle(Theme.chili) }
        }
    }

    private func joinWithInvite() async {
        busy = true
        defer { busy = false }
        do {
            _ = try await store.join(code: code, name: name, address: address, deviceName: deviceName)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func askToJoin() async {
        busy = true
        defer { busy = false }
        do {
            request = try await store.requestToJoin(code: code.filter(\.isNumber), deviceName: deviceName)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func waitForApproval(_ id: String) async {
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(3))
            do {
                switch try await store.checkRequest(id) {
                case "approved": return
                case "denied": waitNote = nil; error = "The request was denied."; request = nil; return
                case "expired": waitNote = nil; error = "The code expired. Ask for a new one."; request = nil; return
                default: break
                }
            } catch {
                waitNote = "Couldn't reach Foooood, still trying…"
            }
        }
    }
}

private extension String {
    /// "123456" → "123 456"
    var chunked: String { count == 6 ? "\(prefix(3)) \(suffix(3))" : self }
}

// MARK: - Welcome (households step 3, 2026-12-22)

/// Shown instead of the app on a device that isn't in a household, and right after a new household joins until it
/// has followed at least 3 channels and gone through the steps: channels → top channel → preferences.
struct WelcomeFlow: View {
    private var store: HouseholdStore { .shared }
    private enum Step: Hashable { case start, join(Int), top, prefs }
    @State private var step: Step = .start

    var body: some View {
        Group {
            if store.paused {
                PausedHouseholdView()
            } else if store.household == nil {
                if case .join(let mode) = step { joinForm(mode) } else { start }
            } else {
                switch step {
                case .top: WelcomeTopChannel(onBack: { step = .start }, onNext: { step = .prefs })
                case .prefs: WelcomePreferences(onBack: { step = .top }, onDone: { store.finishWelcome() })
                default: WelcomeChannels(onNext: { step = .top })
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 520, minHeight: 620)
        #endif
        .background(Theme.page)
    }

    private var start: some View {
        VStack(spacing: 28) {
            Spacer(minLength: 20)
            Image("Logo")
                .resizable()
                .scaledToFit()
                .frame(width: 96, height: 96)
                .accessibilityHidden(true)
            VStack(spacing: 10) {
                Text("Welcome to Foooood")
                    .font(.largeTitle.bold())
                    .multilineTextAlignment(.center)
                Text("Dinner ideas from the vegetarian YouTube cooks you pick, with the recipe and what you already have at home.")
                    .font(.title3)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            Spacer(minLength: 20)
            VStack(spacing: 12) {
                Button { step = .join(0) } label: {
                    Text("I Have an Invite Code").frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .tint(Theme.saffron)
                .controlSize(.large)
                Button { step = .join(1) } label: {
                    Text("Add to My Household").frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .controlSize(.large)
                Text("Foooood is invite-only for now. Your invite code comes from the person who invited you; “Add to My Household” is for another device in a home that already uses Foooood.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
        }
        .padding(32)
        .frame(maxWidth: 520)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func joinForm(_ mode: Int) -> some View {
        NavigationStack {
            Form {
                Section {
                    Text(mode == 0
                         ? "Enter the invite code you were sent, a name for your household, and your home address."
                         : "On a device already in your household, go to Tonight, open the ⋯ menu › Household › Add a Device, then enter the 6-digit code it shows.")
                        .foregroundStyle(.secondary)
                }
                JoinHouseholdSections(startMode: mode, showsPicker: false)
            }
            .formStyle(.grouped)
            .navigationTitle(mode == 0 ? "Create Your Household" : "Add This Device")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Back") { step = .start }
                }
            }
        }
    }
}

/// Welcome step: follow at least 3 channels (suggestions, or search YouTube by name or @handle).
struct WelcomeChannels: View {
    var onNext: () -> Void
    static let minimum = 3
    private let api = APIClient()
    @State private var following: [ChannelInfo] = []
    @State private var suggestions: [SuggestedChannel] = []
    @State private var found: [FoundChannel] = []
    @State private var query = ""
    @State private var searching = false
    @State private var busy: Set<String> = []
    @State private var error: String?

    private var followingIDs: Set<String> { Set(following.map(\.id)) }
    private var ready: Bool { following.count >= Self.minimum }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text("Pick at least \(Self.minimum) channels you like to cook from. Tonight's dinner ideas come from their newest videos. You can change them any time from Channels on Tonight.")
                        .foregroundStyle(.secondary)
                }
                if !following.isEmpty {
                    Section("Following · \(following.count) of 30") {
                        ForEach(following) { c in
                            row(id: c.id, name: c.name, detail: nil, logo: c.logoUrl, on: true)
                        }
                    }
                }
                Section {
                    HStack {
                        TextField("Channel name or @handle", text: $query)
                            .autocorrectionDisabled()
                            #if os(iOS)
                            .textInputAutocapitalization(.never)
                            #endif
                            .submitLabel(.search)
                            .onSubmit { Task { await search() } }
                        if searching {
                            ProgressView().controlSize(.small)
                        } else {
                            Button("Search") { Task { await search() } }
                                .disabled(query.trimmingCharacters(in: .whitespaces).count < 2)
                        }
                    }
                    ForEach(found.filter { !followingIDs.contains($0.id) }) { c in
                        row(id: c.id, name: c.name, detail: c.statsLine, logo: c.logoUrl, on: false)
                    }
                } header: {
                    Text("Find a Channel on YouTube")
                }
                let open = suggestions.filter { !followingIDs.contains($0.id) }
                ForEach(["indian", "international"], id: \.self) { region in
                    let list = open.filter { $0.region == region }
                    if !list.isEmpty {
                        Section(region == "indian" ? "Suggested · Indian" : "Suggested · International") {
                            ForEach(list) { s in
                                row(id: s.id, name: s.name, detail: s.statsLine, logo: s.logoUrl, on: false)
                            }
                        }
                    }
                }
                if let error {
                    Section { Text(error).foregroundStyle(Theme.chili) }
                }
            }
            .navigationTitle("Pick Your Channels")
            .safeAreaInset(edge: .bottom) {
                Button(action: onNext) {
                    Text(ready ? "Next" : "Follow \(Self.minimum - following.count) more to continue")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .tint(Theme.saffron)
                .controlSize(.large)
                .disabled(!ready)
                .padding()
                .background(.bar)
            }
            .task { await reload() }
        }
    }

    private func row(id: String, name: String, detail: String?, logo: URL?, on: Bool) -> some View {
        HStack(spacing: 12) {
            ChannelAvatar(channel: FeedVideo.Channel(id: id, title: name, approved: on, logoUrl: logo), fixedSize: 36)
            VStack(alignment: .leading, spacing: 2) {
                Text(name).lineLimit(1)
                if let detail, !detail.isEmpty {
                    Text(detail).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            if busy.contains(id) {
                ProgressView().controlSize(.small)
            } else if on {
                Button("Following") { Task { await set(id, following: false) } }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .accessibilityHint("Unfollow \(name)")
            } else {
                Button("Subscribe") { Task { await set(id, following: true) } }
                    .buttonStyle(.borderedProminent)
                    .tint(Theme.saffron)
                    .controlSize(.small)
            }
        }
        .padding(.vertical, 2)
    }

    private func reload() async {
        if let infos = try? await api.channels() { following = infos }
        if let more = try? await api.suggestedChannels() { suggestions = more }
    }

    private func set(_ id: String, following on: Bool) async {
        busy.insert(id)
        defer { busy.remove(id) }
        do {
            if on { try await api.subscribe(channelID: id) } else { try await api.unsubscribe(channelID: id) }
            error = nil
            await reload()
        } catch {
            self.error = (error as? APIError)?.errorDescription ?? "Couldn't change that channel. Try again."
        }
    }

    private func search() async {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard q.count >= 2 else { return }
        searching = true
        defer { searching = false }
        do {
            found = try await api.findChannels(q).channels
            error = found.isEmpty ? "No channels found for “\(q)”. Try its @handle." : nil
        } catch {
            self.error = (error as? APIError)?.errorDescription ?? "Couldn't search right now. Try again."
        }
    }
}

/// Welcome step: the household's top channel (first in Search and the Top 10), or none.
struct WelcomeTopChannel: View {
    var onBack: () -> Void
    var onNext: () -> Void
    private let api = APIClient()
    private var favorites: FavoritesStore { .shared }
    @State private var channels: [ChannelInfo] = []

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text("Your top channel's best match comes first in Search, and it leads Tonight's Top 10. You can change it later in Preferences.")
                        .foregroundStyle(.secondary)
                }
                Section {
                    choice(id: nil, name: "No Top Channel", logo: nil)
                    ForEach(channels.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }) { c in
                        choice(id: c.id, name: c.name, logo: c.logoUrl)
                    }
                }
            }
            .navigationTitle("Pick a Top Channel")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Back", action: onBack) }
            }
            .safeAreaInset(edge: .bottom) {
                Button(action: onNext) { Text("Next").frame(maxWidth: .infinity) }
                    .buttonStyle(.borderedProminent)
                    .tint(Theme.saffron)
                    .controlSize(.large)
                    .padding()
                    .background(.bar)
            }
            .task { if let infos = try? await api.channels() { channels = infos } }
        }
    }

    private func choice(id: String?, name: String, logo: URL?) -> some View {
        Button {
            favorites.setTop(id, name: id == nil ? nil : name)
        } label: {
            HStack(spacing: 12) {
                if let id {
                    ChannelAvatar(channel: FeedVideo.Channel(id: id, title: name, approved: true, logoUrl: logo), fixedSize: 32)
                } else {
                    Image(systemName: "circle.slash")
                        .frame(width: 32, height: 32)
                        .foregroundStyle(.secondary)
                }
                Text(name).foregroundStyle(.primary)
                Spacer()
                if favorites.top == id {
                    Image(systemName: "checkmark").foregroundStyle(Theme.saffron).fontWeight(.semibold)
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(favorites.top == id ? .isSelected : [])
    }
}

/// Welcome step: weeknight cook time and ingredients to never show (both optional).
struct WelcomePreferences: View {
    var onBack: () -> Void
    var onDone: () -> Void
    private var prefs: PreferencesStore { .shared }
    @State private var newDislike = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Weeknight cook time", selection: Binding(get: { prefs.maxMinutes }, set: { prefs.setMaxMinutes($0) })) {
                        ForEach(PreferencesStore.timeChoices, id: \.self) { minutes in
                            Text(minutes == 0 ? "Any length" : "Up to \(minutes) min").tag(minutes)
                        }
                    }
                } footer: {
                    Text("Longer dishes won't be picked for Tonight's Top 10.")
                }
                Section {
                    ForEach(prefs.dislikes, id: \.self) { word in
                        HStack {
                            Text(word.capitalized)
                            Spacer()
                            Button("Remove", systemImage: "minus.circle") { prefs.removeDislike(word) }
                                .labelStyle(.iconOnly)
                                .buttonStyle(.borderless)
                                .foregroundStyle(.secondary)
                        }
                    }
                    HStack {
                        TextField("Add an ingredient, like mushroom", text: $newDislike)
                            .autocorrectionDisabled()
                            #if os(iOS)
                            .textInputAutocapitalization(.never)
                            #endif
                            .submitLabel(.done)
                            .onSubmit(add)
                        Button("Add", action: add)
                            .disabled(newDislike.trimmingCharacters(in: .whitespaces).count < 2)
                    }
                } header: {
                    Text("Never Show Me")
                } footer: {
                    Text("Recipes using these are hidden everywhere. Foooood never shows meat or fish.")
                }
            }
            .formStyle(.grouped)
            .navigationTitle("A Few Preferences")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Back", action: onBack) }
            }
            .safeAreaInset(edge: .bottom) {
                Button(action: onDone) { Text("Show Me Dinner Ideas").frame(maxWidth: .infinity) }
                    .buttonStyle(.borderedProminent)
                    .tint(Theme.saffron)
                    .controlSize(.large)
                    .padding()
                    .background(.bar)
            }
        }
    }

    private func add() {
        if prefs.addDislike(newDislike) { newDislike = "" }
    }
}

/// The household was paused by the person who invited it.
struct PausedHouseholdView: View {
    private let api = APIClient()
    @State private var checking = false

    var body: some View {
        ContentUnavailableView {
            Label("Your Household Is Paused", systemImage: "pause.circle")
        } description: {
            Text("The person who invited you has paused Foooood for your household. Ask them to turn it back on.")
        } actions: {
            Button {
                Task {
                    checking = true
                    defer { checking = false }
                    if (try? await api.householdInfo()) != nil { HouseholdStore.shared.paused = false }
                }
            } label: {
                if checking { ProgressView() } else { Text("Try Again") }
            }
            .buttonStyle(.borderedProminent)
            .tint(Theme.saffron)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

// MARK: - Usage (the owner view, 2026-12-22): only the owner's main device (the MacBook) can open it.

struct UsageView: View {
    private let api = APIClient()
    @State private var usage: OwnerUsage?
    @State private var error: String?

    var body: some View {
        Form {
            if let usage {
                todaySection(usage)
                costSection(usage.claudeCost)
                channelsSection(usage.channels)
                Section {
                    ForEach(usage.households) { h in householdRow(h) }
                } header: {
                    Text("Households")
                } footer: {
                    Text("Each household's own daily limits; they reset at midnight Pacific.")
                }
                historySection(usage.history)
            } else if let error {
                Section { Text(error).foregroundStyle(Theme.chili) }
            } else {
                Section { ProgressView("Loading usage…") }
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Usage")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("Refresh", systemImage: "arrow.clockwise") { Task { await load() } }
            }
        }
        .task { await load() }
    }

    private func load() async {
        do {
            usage = try await api.ownerUsage()
            error = nil
        } catch {
            if !error.isCancellation { self.error = error.localizedDescription }
        }
    }

    private func meterColor(_ share: Double) -> Color {
        share >= 0.95 ? Theme.chili : share >= 0.8 ? .orange : Theme.herb
    }

    private func meter(_ label: String, used: Int, limit: Int) -> some View {
        let share = limit > 0 ? min(1, Double(used) / Double(limit)) : 0
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(label)
                Spacer()
                Text("\(used.formatted()) of \(limit.formatted())")
                    .monospacedDigit()
                    .foregroundStyle(share >= 0.8 ? meterColor(share) : .secondary)
            }
            ProgressView(value: share)
                .tint(meterColor(share))
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    private func todaySection(_ u: OwnerUsage) -> some View {
        Section {
            ForEach(u.meters) { m in meter(m.label, used: m.used, limit: m.limit) }
        } header: {
            Text("Today, Across Everyone")
        } footer: {
            Text("Resets at midnight Pacific. Orange past 80%, red past 95%.")
        }
    }

    private func costSection(_ c: OwnerUsage.Cost) -> some View {
        Section {
            LabeledContent("Today", value: c.todayUsd.formatted(.currency(code: "USD").precision(.fractionLength(2...4))))
            LabeledContent("This month", value: c.monthUsd.formatted(.currency(code: "USD").precision(.fractionLength(2...4))))
            ForEach(c.byKind) { k in
                LabeledContent {
                    Text(k.usd.formatted(.currency(code: "USD").precision(.fractionLength(2...4)))).monospacedDigit()
                } label: {
                    Text("\(Self.kindName(k.kind)) · \(k.calls) call\(k.calls == 1 ? "" : "s")")
                        .foregroundStyle(.secondary)
                }
            }
        } header: {
            Text("Estimated Claude Cost")
        } footer: {
            Text(c.note)
        }
    }

    static func kindName(_ kind: String) -> String {
        switch kind {
        case "recipe": "Recipes"
        case let k where k.contains("flyer") || k.contains("tile"): "Flyers"
        case let k where k.contains("receipt"): "Receipts"
        case let k where k.contains("shelf"): "Shelf life"
        case let k where k.contains("judge") || k.contains("match") || k.contains("plan"): "Price matching"
        case let k where k.contains("name"): "Product names"
        default: kind.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    private func channelsSection(_ ch: OwnerUsage.Channels) -> some View {
        Section {
            LabeledContent("Followed (all households)", value: "\(ch.followed)")
            LabeledContent("Push on", value: "\(ch.pushOn) of \(ch.followed)")
            LabeledContent("Last new video", value: Self.relative(ch.lastNewVideoAt) ?? "None in 3 days")
        } header: {
            Text("Channels")
        } footer: {
            Text("With push on, YouTube tells Foooood about new uploads, so channels cost almost no YouTube reads.")
        }
    }

    private func householdRow(_ h: OwnerUsage.Household) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                Text(h.name).font(.headline)
                if h.isAdmin {
                    Text("You").font(.caption2.weight(.semibold))
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(Theme.saffron.opacity(0.16), in: .capsule)
                        .foregroundStyle(Theme.saffron)
                }
                if h.status == "paused" {
                    Text("Paused").font(.caption2.weight(.semibold)).foregroundStyle(.orange)
                }
                Spacer()
                Text(Self.relative(h.lastActive).map { "Active \($0)" } ?? "Never active")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Text([h.zip, "\(h.devices) device\(h.devices == 1 ? "" : "s")",
                  h.channelLimit.map { "\(h.channels) of \($0) channels" } ?? "\(h.channels) channels"]
                    .compactMap { $0 }.joined(separator: " · "))
                .font(.caption)
                .foregroundStyle(.secondary)
            let busy = h.usage.filter { $0.used > 0 }
            if busy.isEmpty {
                Text("Nothing used today").font(.caption).foregroundStyle(.tertiary)
            } else {
                ForEach(busy) { use in
                    meter(Self.capName(use.kind), used: use.used, limit: use.cap)
                        .font(.caption)
                }
            }
        }
        .padding(.vertical, 4)
    }

    static func capName(_ kind: String) -> String {
        switch kind {
        case "match": "Price checks"
        case "shelf": "Shelf life"
        case "receipt": "Receipt scans"
        case "search": "Recipe searches"
        case "channel_search": "Channel searches"
        case "subscribe": "Subscribe changes"
        default: kind
        }
    }

    private func historySection(_ days: [OwnerUsage.Day]) -> some View {
        Section {
            Chart(days) { d in
                BarMark(x: .value("Day", Self.shortDay(d.day)), y: .value("YouTube reads", d.youtubeUnits))
                    .foregroundStyle(Theme.saffron)
            }
            .chartYAxisLabel("YouTube reads")
            .frame(height: 140)
            Chart(days) { d in
                BarMark(x: .value("Day", Self.shortDay(d.day)), y: .value("Claude calls", d.claudeCalls))
                    .foregroundStyle(Theme.herb)
            }
            .chartYAxisLabel("Claude calls")
            .frame(height: 140)
            LabeledContent("Claude cost, 7 days",
                           value: days.reduce(0) { $0 + $1.claudeUsd }.formatted(.currency(code: "USD").precision(.fractionLength(2...4))))
        } header: {
            Text("Last 7 Days")
        }
    }

    /// "2026-12-22" → "Tue"
    static func shortDay(_ day: String) -> String {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd"
        f.timeZone = TimeZone(identifier: "America/Los_Angeles")
        guard let date = f.date(from: day) else { return day }
        return date.formatted(.dateTime.weekday(.abbreviated))
    }

    /// An ISO time → "5 minutes ago" (nil when missing).
    static func relative(_ iso: String?) -> String? {
        guard let iso else { return nil }
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let plain = ISO8601DateFormatter()
        let sqlite = DateFormatter()
        sqlite.dateFormat = "yyyy-MM-dd HH:mm:ss"
        sqlite.timeZone = TimeZone(identifier: "UTC")
        guard let date = withFraction.date(from: iso) ?? plain.date(from: iso) ?? sqlite.date(from: iso) else { return nil }
        return date.formatted(.relative(presentation: .named))
    }
}

