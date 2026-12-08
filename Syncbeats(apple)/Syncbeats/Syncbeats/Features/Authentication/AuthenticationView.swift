import SwiftUI

struct AuthenticationView: View {
    @Bindable var model: AppModel
    let palette: NativePalette
    @State private var name = ""
    @State private var password = ""
    @State private var otp = ""
    @State private var revealPassword = false
    @FocusState private var focused: Field?
    private enum Field { case name, email, password, otp }

    var body: some View {
        GeometryReader { geometry in
            let layout = EntryLayout(size: geometry.size)
            ScrollView {
                form(layout: layout)
                    .frame(width: min(layout.contentWidth, 460))
                    .background(palette.panel, in: RoundedRectangle(cornerRadius: 16))
                    .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(palette.line) }
                    .padding(.vertical, 24)
                    .frame(minHeight: geometry.size.height, alignment: .center)
                    .frame(maxWidth: .infinity)
            }
        }
        .onChange(of: model.accountMode) { _, mode in
            password = ""; otp = ""; revealPassword = false
            focused = mode == .signup ? .name : .email
        }
    }

    private var title: String {
        switch model.accountMode {
        case .login: "Sign in to SyncBeats"
        case .signup: "Create your account"
        case .forgot: "Reset your password"
        case .reset: "Choose a new password"
        }
    }
    private var recoveryDetail: String? {
        switch model.accountMode {
        case .login, .signup: nil
        case .forgot: "Enter the email address you use with SyncBeats"
        case .reset: "Use the six-digit code from your email"
        }
    }
    private var submitTitle: String {
        switch model.accountMode {
        case .login: "Sign in"
        case .signup: "Create account"
        case .forgot: "Send reset code"
        case .reset: "Update password"
        }
    }

    private func form(layout: EntryLayout) -> some View {
        VStack(alignment: .leading, spacing: layout.scaled(12, 17)) {
            Text(title).font(.system(size: layout.scaled(27, 33), weight: .medium)).tracking(-0.6).accessibilityAddTraits(.isHeader)
            if let recoveryDetail {
                Text(recoveryDetail).font(.subheadline).foregroundStyle(palette.secondary)
            }
            if model.accountMode == .login || model.accountMode == .signup {
                Button { Task { await model.signInWithGoogle() } } label: {
                    HStack(spacing: 8) {
                        Image("GoogleLogo").resizable().scaledToFit()
                            .frame(width: layout.scaled(15, 18), height: layout.scaled(15, 18)).accessibilityHidden(true)
                        Text(model.googleSignInStatus ?? "Continue with Google").font(.system(size: layout.scaled(12, 14)))
                    }.frame(maxWidth: .infinity, minHeight: layout.scaled(44, 48))
                        .background(palette.raised, in: RoundedRectangle(cornerRadius: 8))
                        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(palette.line))
                }.buttonStyle(NativeButtonStyle(palette: palette)).padding(.top, 4)
                HStack(spacing: 12) {
                    Rectangle().fill(palette.line).frame(height: 1)
                    Text("or use your email")
                        .font(.footnote).foregroundStyle(palette.quiet)
                        .fixedSize(horizontal: true, vertical: false)
                    Rectangle().fill(palette.line).frame(height: 1)
                }
            }
            if model.accountMode == .signup {
                input(label: "Your name", layout: layout) {
                    TextField("Your name", text: $name).textContentType(.name).focused($focused, equals: .name)
                        .onSubmit { focused = .email }
                }
            }
            input(label: "Email address", layout: layout) {
                TextField("you@example.com", text: $model.email).textContentType(.emailAddress).focused($focused, equals: .email)
                    .onSubmit { if model.accountMode == .forgot { submit() } else { focused = model.accountMode == .reset ? .otp : .password } }
            }
            if model.accountMode == .reset {
                input(label: "Email verification code", layout: layout) {
                    TextField("Six-digit code", text: $otp).textContentType(.oneTimeCode).focused($focused, equals: .otp)
                        .onSubmit { focused = .password }
                }
            }
            if model.accountMode != .forgot {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text(model.accountMode == .reset ? "New password" : "Password").font(.system(size: layout.scaled(12, 13))).foregroundStyle(palette.secondary)
                        Spacer()
                        if model.accountMode == .login {
                            Button("Forgot password?") { model.enterAccount(.forgot) }
                                .buttonStyle(NativeButtonStyle(palette: palette)).font(.system(size: layout.scaled(12, 13))).foregroundStyle(palette.gold)
                        }
                    }
                    HStack(spacing: 4) {
                        Group {
                            if revealPassword { TextField("Your password", text: $password) }
                            else { SecureField("Your password", text: $password) }
                        }
                        .textContentType(model.accountMode == .login ? .password : .newPassword)
                        .focused($focused, equals: .password).onSubmit(submit)
                        .privacySensitive()
                        Button(revealPassword ? "Hide" : "Show") { revealPassword.toggle() }
                            .buttonStyle(NativeButtonStyle(palette: palette)).font(.system(size: layout.scaled(12, 13))).foregroundStyle(palette.quiet)
                            .accessibilityLabel(revealPassword ? "Hide password" : "Show password")
                    }.textFieldStyle(.plain).font(.system(size: layout.scaled(13, 15))).padding(layout.scaled(12, 16))
                        .background(palette.background.opacity(0.7), in: RoundedRectangle(cornerRadius: 8))
                        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(palette.line))
                    if model.accountMode != .login {
                        Text("Use at least 8 characters.").font(.system(size: layout.scaled(12, 13))).foregroundStyle(palette.quiet)
                    }
                }
            }
            InlineStatus(model: model, palette: palette, fontSize: layout.scaled(12, 13))
            GoldButton(title: submitTitle, palette: palette, working: model.isWorking,
                       fontSize: layout.scaled(12, 14), minimumHeight: layout.scaled(44, 48), action: submit)
                .frame(maxWidth: .infinity).keyboardShortcut(.defaultAction)
            Group {
                switch model.accountMode {
                case .login, .signup:
                    let signingIn = model.accountMode == .login
                    HStack(spacing: 4) {
                        Text(signingIn ? "New to SyncBeats?" : "Already have an account?")
                            .foregroundStyle(palette.quiet)
                        Button(signingIn ? "Create an account" : "Sign in") {
                            model.enterAccount(signingIn ? .signup : .login)
                        }
                    }
                case .forgot, .reset:
                    Button("Back to sign in") { model.enterAccount(.login) }
                }
            }
            .font(.footnote)
            .foregroundStyle(palette.gold)
            .buttonStyle(NativeButtonStyle(palette: palette))
            .frame(maxWidth: .infinity)
            Button("Back to welcome", systemImage: "chevron.left") { model.showIntroduction() }
                .buttonStyle(NativeButtonStyle(palette: palette)).font(.system(size: layout.scaled(10, 12))).foregroundStyle(palette.quiet).padding(.top, 7)
        }
        .padding(layout.scaled(20, 32))
        .disabled(model.isWorking)
        .nativePageTransition(value: model.accountMode)
    }

    private func input<Content: View>(label: String, layout: EntryLayout, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(label).font(.system(size: layout.scaled(12, 13))).foregroundStyle(palette.secondary)
            content().textFieldStyle(.plain).font(.system(size: layout.scaled(13, 15))).padding(layout.scaled(12, 16))
                .background(palette.background.opacity(0.7), in: RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(palette.line))
                .accessibilityLabel(label)
        }
    }

    private func submit() {
        Task {
            let success = await model.submit(name: name, email: model.email, password: password, otp: otp)
            if success { password = ""; revealPassword = false }
            else if let error = model.errorMessage?.lowercased() {
                if error.contains("email") { focused = .email }
                else if error.contains("password") { focused = .password }
                else if error.contains("name") { focused = .name }
                else if error.contains("code") { focused = .otp }
            }
        }
    }
}
