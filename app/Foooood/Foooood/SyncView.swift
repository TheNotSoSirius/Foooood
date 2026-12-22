//
//  SyncView.swift
//  Foooood
//
//  Preferences › Sync iPhone & Mac: turn sync on with a new key, or join with the key from the other device;
//  send the key by AirDrop, Messages to yourself, a QR code or copy-paste; see when it last synced.
//

import CoreImage.CIFilterBuiltins
import SwiftData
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

/// Preferences › Household: join one (with an invite, or as another device of a household), or manage yours:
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

        if let pending = info?.pending, !pending.isEmpty {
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
                    Label(device.name, systemImage: device.name.localizedCaseInsensitiveContains("mac") ? "laptopcomputer" : "iphone")
                    Spacer()
                    if device.thisDevice {
                        Text("This device").font(.caption).foregroundStyle(.secondary)
                    } else {
                        Button("Remove", role: .destructive) { act { try await store.remove(deviceID: device.id) } }
                            .buttonStyle(.borderless)
                            .disabled(busy)
                    }
                }
            }
            if let deviceCode {
                VStack(alignment: .leading, spacing: 6) {
                    Text("On the new device: Preferences › Household › Add This Device, and enter")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    Text(deviceCode.code.chunked)
                        .font(.system(.largeTitle, design: .rounded).weight(.bold).monospacedDigit())
                        .textSelection(.enabled)
                    Text("Works for 10 minutes. Its request shows up here to approve.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                .padding(.vertical, 4)
            } else {
                Button("Add a Device", systemImage: "plus.circle") {
                    act { deviceCode = try await store.newDeviceCode() }
                }
                .disabled(busy)
            }
        } header: {
            Text("Devices")
        }

        if store.household?.isAdmin == true {
            Section {
                if let householdInvite {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(householdInvite.code)
                            .font(.system(.title, design: .monospaced).weight(.bold))
                            .textSelection(.enabled)
                        Text("Send this to them. In Foooood they choose Join With an Invite. Works once, for 7 days.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        ShareLink(item: "Join my Foooood household invite: install Foooood, open Preferences › Household › Join With an Invite, and enter \(householdInvite.code)") {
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
private struct JoinHouseholdSections: View {
    @State private var store = HouseholdStore.shared
    @State private var mode = 0
    @State private var code = ""
    @State private var name = ""
    @State private var address = ""
    @State private var deviceName = HouseholdStore.defaultDeviceName
    @State private var busy = false
    @State private var error: String?
    @State private var request: (id: String, check: String)?
    @State private var waitNote: String?

    var body: some View {
        Section {
            Picker("Join", selection: $mode) {
                Text("Join With an Invite").tag(0)
                Text("Add This Device").tag(1)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
        } footer: {
            Text(mode == 0
                 ? "Starting a household for your home, with the invite code you were sent."
                 : "Your household already uses Foooood: on one of its devices, open Household › Add a Device for a 6-digit code.")
        }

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
                    if busy { ProgressView() } else { Text("Join") }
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
