import SwiftUI

struct LaunchView: View {
    let palette: NativePalette

    var body: some View {
        VStack(spacing: 20) {
            BrandMark(palette: palette).frame(width: 72, height: 72)
                .accessibilityHidden(true)
            Text("SyncBeats")
                .font(.largeTitle.weight(.medium))
                .accessibilityAddTraits(.isHeader)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
