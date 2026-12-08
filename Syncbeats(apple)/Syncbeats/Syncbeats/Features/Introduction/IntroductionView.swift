import SwiftUI

struct IntroductionView: View {
    let model: AppModel
    let palette: NativePalette

    var body: some View {
        GeometryReader { geometry in
            let layout = EntryLayout(size: geometry.size)
            let horizontal = layout.contentWidth >= 720
            let arrangement = horizontal
                ? AnyLayout(HStackLayout(alignment: .center, spacing: layout.scaled(40, 64)))
                : AnyLayout(VStackLayout(alignment: .leading, spacing: 28))
            ScrollView {
                arrangement {
                    welcome(layout: layout)
                    roomPreview
                        .frame(maxWidth: 460)
                        .frame(maxWidth: .infinity)
                }
                .frame(width: min(layout.contentWidth, horizontal ? 1040 : 460))
                .padding(.vertical, 28)
                .frame(minHeight: geometry.size.height, alignment: .center)
                .frame(maxWidth: .infinity)
            }
        }
    }

    private func welcome(layout: EntryLayout) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Listen together")
                .font(.system(layout.contentWidth >= 720 ? .largeTitle : .title, design: .serif, weight: .medium))
                .accessibilityAddTraits(.isHeader)
            Text("Start a listening room, share its code, and add songs to the same queue from any connected device.")
                .font(.body)
                .foregroundStyle(palette.secondary)
                .fixedSize(horizontal: false, vertical: true)
            VStack(alignment: .leading, spacing: 8) {
                GoldButton(title: "Create an account", palette: palette, fontSize: 14, minimumHeight: 48) {
                    model.enterAccount(.signup)
                }
                .keyboardShortcut(.defaultAction)
                Button {
                    model.enterAccount(.login)
                } label: {
                    Text("Sign in")
                        .font(.subheadline.weight(.medium))
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(NativeButtonStyle(palette: palette))
                .foregroundStyle(palette.text)
            }
            .frame(maxWidth: 280)
            .padding(.top, 8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var roomPreview: some View {
        VStack(alignment: .leading, spacing: 20) {
            Label("Shared queue", systemImage: "list.bullet")
                .font(.subheadline.weight(.medium))
                .foregroundStyle(palette.secondary)
            HStack(spacing: 12) {
                Image(systemName: "play.fill")
                    .font(.system(size: 20))
                    .foregroundStyle(palette.gold)
                    .frame(width: 52, height: 52)
                    .background(palette.raised, in: RoundedRectangle(cornerRadius: 10))
                Image(systemName: "waveform")
                    .resizable()
                    .scaledToFit()
                    .frame(height: 34)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .foregroundStyle(palette.gold)
            }
            Rectangle().fill(palette.line).frame(height: 1)
            HStack(spacing: 0) {
                device("iphone")
                device("ipad")
                device("laptopcomputer")
            }
        }
        .padding(24)
        .background(palette.panel, in: RoundedRectangle(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(palette.line) }
        .accessibilityHidden(true)
    }

    private func device(_ symbol: String) -> some View {
        Image(systemName: symbol)
            .font(.system(size: 22))
            .foregroundStyle(palette.secondary)
            .frame(maxWidth: .infinity)
    }
}
