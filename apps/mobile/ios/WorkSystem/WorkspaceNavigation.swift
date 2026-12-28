import UIKit

/// The child page receives keyboard-guide layouts that don't resize the tab controller.
final class WorkspacePage: UIViewController {
    var layoutChanged: (() -> Void)?

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        layoutChanged?()
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        layoutChanged?()
    }
}

/// A plain control keeps the edges of both labels outside the mask of a configured button.
final class ConversationTitle: UIButton {
    private let heading = UILabel()
    private let context = UILabel()

    init(title: String, subtitle: String?, action: UIAction?) {
        super.init(frame: .zero)
        heading.text = title
        context.text = subtitle
        context.textColor = UIColor { traits in
            let dark = traits.userInterfaceStyle == .dark
            let increased = traits.accessibilityContrast == .high
            let level: CGFloat = increased ? (dark ? 212 : 64) : (dark ? 163 : 115)
            return UIColor(white: level / 255, alpha: 1)
        }
        for label in [heading, context] {
            label.textAlignment = .center
            label.adjustsFontForContentSizeCategory = true
            label.lineBreakMode = .byTruncatingTail
            label.isAccessibilityElement = false
            addSubview(label)
        }
        isAccessibilityElement = true
        accessibilityLabel = [title, subtitle].compactMap { $0 }.joined(separator: ", ")
        accessibilityTraits = action == nil ? .header : .button
        isUserInteractionEnabled = action != nil
        if let action { addAction(action, for: .primaryActionTriggered) }
        setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        showsLargeContentViewer = true
        largeContentTitle = accessibilityLabel
        addInteraction(UILargeContentViewerInteraction())
        refreshFonts()
        sizeToFit()
    }

    required init?(coder: NSCoder) { return nil }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        if previous?.preferredContentSizeCategory != traitCollection.preferredContentSizeCategory ||
            previous?.legibilityWeight != traitCollection.legibilityWeight {
            refreshFonts()
        }
    }

    private func refreshFonts() {
        heading.font = .preferredFont(forTextStyle: .headline, compatibleWith: traitCollection)
        context.font = .preferredFont(forTextStyle: .caption1, compatibleWith: traitCollection)
        invalidateIntrinsicContentSize()
        setNeedsLayout()
    }

    override var intrinsicContentSize: CGSize {
        let first = heading.intrinsicContentSize
        let second = context.intrinsicContentSize
        let horizontal = layoutMargins.left + layoutMargins.right
        return CGSize(width: max(44, ceil(max(first.width, second.width)) + horizontal),
                      height: max(44, ceil(first.height) + max(0, ceil(second.height))))
    }

    override func sizeThatFits(_ size: CGSize) -> CGSize {
        let preferred = intrinsicContentSize
        return CGSize(width: size.width > 0 ? min(size.width, preferred.width) : preferred.width,
                      height: size.height > 0 ? min(size.height, preferred.height) : preferred.height)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0, bounds.height > 0 else { return }
        let first = ceil(heading.intrinsicContentSize.height)
        let second = max(0, ceil(context.intrinsicContentSize.height))
        let total = max(1, first + second)
        // Only compress the line pair when the native bar cannot grow any further.
        let factor = min(1, bounds.height / total)
        var y = (bounds.height - total * factor) / 2
        for (label, height) in [(heading, first), (context, second)] {
            label.transform = .identity
            label.bounds = CGRect(x: 0, y: 0, width: bounds.width / factor, height: height)
            label.center = CGPoint(x: bounds.midX, y: y + height * factor / 2)
            label.transform = CGAffineTransform(scaleX: factor, y: factor)
            y += height * factor
        }
    }
}

/// The accessible DOM trigger owns taps unless UIKit needs a physical button
/// on older systems. The presentation point never changes the hit region.
final class WorkspaceMenuAnchor: UIButton {
    var receivesTouches = false
    private var attachment: CGPoint?

    override var canBecomeFocused: Bool { receivesTouches && super.canBecomeFocused }
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        receivesTouches && super.point(inside: point, with: event)
    }

    func place(above composerTop: CGFloat?) {
        attachment = nil
        preferredMenuElementOrder = composerTop == nil ? .automatic : .fixed
        guard let top = composerTop, let host = superview, let window,
              top.isFinite, top <= frame.minY else { return }
        let anchor = CGPoint(x: frame.midX, y: top - 8)
        let available = host.convert(anchor, to: window).y - window.safeAreaInsets.top
        // Four native actions and the section break occupy about 250 pt at
        // the default size. Let UIKit position a larger menu from the + button
        // when there isn't room above the card, without dismissing the keyboard.
        let height = UIFontMetrics(forTextStyle: .body).scaledValue(for: 250, compatibleWith: traitCollection)
        guard available >= max(250, height) else { return }
        if !receivesTouches {
            // A programmatic primary action on iOS 26 can use the source
            // bounds instead of the attachment point. Only move the invisible
            // presentation view. Legacy buttons must stay over the real +.
            frame = CGRect(x: frame.minX, y: anchor.y - 1, width: frame.width, height: 1)
        }
        attachment = convert(anchor, from: host)
    }

    override func menuAttachmentPoint(for configuration: UIContextMenuConfiguration) -> CGPoint {
        attachment ?? super.menuAttachmentPoint(for: configuration)
    }
}
