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
