@preconcurrency import MapLibre
import LeveretCore
import SwiftUI
import UIKit

/// A MapLibre map of one route in the Heath style of the colour scheme, without rotation or pitch.
///
/// The route goes into the `leveret-route` source of the style after the style loads. The start, the finish and the
/// numbered distance marks are annotation views, because they move apart in screen points at each zoom.
/// With a pack, the camera centre stays inside the pack bounds and the zoom stays at 8 or more, so MapLibre asks
/// for no tile outside the pack.
struct LeveretMapView: UIViewRepresentable {
    let style: ResolvedMapStyle
    let points: [GeoPoint]
    /// The planned route, as a pale line under the route.
    var planned: [GeoPoint] = []
    var tones: [MapRouteTone] = []
    var unit: DistanceUnitChoice = .km

    /// The space around the route when the map fits it.
    private static let padding: CGFloat = 24

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> MLNMapView {
        let view = MLNMapView(frame: .zero, styleURL: style.url)
        view.logoView.isHidden = true
        view.attributionButton.isHidden = true
        view.compassView.isHidden = true
        view.allowsRotating = false
        view.allowsTilting = false
        view.showsScale = false
        view.maximumZoomLevel = 18
        view.delegate = context.coordinator
        context.coordinator.update(self, view: view)
        return view
    }

    func updateUIView(_ view: MLNMapView, context: Context) {
        if view.styleURL != style.url { view.styleURL = style.url }
        context.coordinator.update(self, view: view)
    }

    /// The delegate of the map: it feeds the overlay sources and keeps the camera inside a pack.
    @MainActor
    final class Coordinator: NSObject, @preconcurrency MLNMapViewDelegate {
        private var points: [GeoPoint] = []
        private var planned: [GeoPoint] = []
        private var tones: [MapRouteTone] = []
        private var unit: DistanceUnitChoice?
        private var scheme: MapScheme = .light
        private var marks: [RouteMarkAnnotation] = []
        private var packBounds: GeoBounds?
        private var fitted = false

        func update(_ map: LeveretMapView, view: MLNMapView) {
            let routeChanged = map.points != points || map.tones != tones || map.planned != planned
            planned = map.planned
            points = map.points
            tones = map.tones
            packBounds = map.style.packBounds
            if routeChanged || map.unit != unit || map.style.scheme != scheme {
                unit = map.unit
                scheme = map.style.scheme
                placeMarks(view)
            }
            view.minimumZoomLevel = packBounds == nil ? 0 : Double(OfflineMaps.zoomLevels.lowerBound)
            guard routeChanged, let style = view.style else { return }
            feed(style)
            fit(view)
        }

        func mapView(_ mapView: MLNMapView, didFinishLoading style: MLNStyle) {
            if let chevron = Self.chevron { style.setImage(chevron, forName: DesignTokens.Map.chevronImage) }
            feed(style)
        }

        func mapViewDidFinishLoadingMap(_ mapView: MLNMapView) {
            if !fitted { fit(mapView) }
            arrangeMarks(mapView)
        }

        func mapViewRegionIsChanging(_ mapView: MLNMapView) {
            arrangeMarks(mapView)
        }

        func mapView(_ mapView: MLNMapView, regionDidChangeAnimated animated: Bool) {
            arrangeMarks(mapView)
        }

        func mapView(_ mapView: MLNMapView, viewFor annotation: any MLNAnnotation) -> MLNAnnotationView? {
            (annotation as? RouteMarkAnnotation).map { RouteMarkView(kind: $0.kind, theme: scheme.theme) }
        }

        func mapView(_ mapView: MLNMapView, didAdd annotationViews: [MLNAnnotationView]) {
            arrangeMarks(mapView)
        }

        /// Replaces the marks after a change of the route or the unit.
        private func placeMarks(_ view: MLNMapView) {
            view.removeAnnotations(marks)
            marks = []
            guard let first = points.first, let last = points.last, points.count > 1, let unit else { return }
            marks = [RouteMarkAnnotation(.start, at: first), RouteMarkAnnotation(.finish, at: last)]
                + RouteMarks.distances(points, unit: unit).map { RouteMarkAnnotation(.distance($0.number), at: $0.point) }
            view.addAnnotations(marks)
        }

        /// Moves the start and the finish apart and hides each distance mark that touches another mark.
        private func arrangeMarks(_ view: MLNMapView) {
            guard marks.count > 1 else { return }
            let places = marks.map { view.convert($0.coordinate, toPointTo: view).place }
            let layout = RouteMarks.layout(
                start: places[0], finish: places[1], marks: Array(places.dropFirst(2)), diameter: Double(RouteMarkStyle.endDiameter),
                spacing: 0
            )
            let shown = Set(layout.shown)
            for (index, mark) in marks.enumerated() {
                guard let markView = view.view(for: mark) else { continue }
                switch index {
                case 0: markView.centerOffset = CGVector(dx: layout.start.x - places[0].x, dy: layout.start.y - places[0].y)
                case 1: markView.centerOffset = CGVector(dx: layout.finish.x - places[1].x, dy: layout.finish.y - places[1].y)
                default: markView.alpha = shown.contains(index - 2) ? 1 : 0
                }
            }
        }

        func mapView(_ mapView: MLNMapView, shouldChangeFrom oldCamera: MLNMapCamera, to newCamera: MLNMapCamera) -> Bool {
            guard let packBounds else { return true }
            let centre = newCamera.centerCoordinate
            return packBounds.contains(GeoPoint(lat: centre.latitude, lon: centre.longitude))
        }

        /// Puts the route lines into the overlay source of the style.
        private func feed(_ style: MLNStyle) {
            let encoding = String.Encoding.utf8.rawValue
            if let route = style.source(withIdentifier: "leveret-route") as? MLNShapeSource {
                route.shape = try? MLNShape(data: MapOverlay.routeGeoJSON(points, tones: tones), encoding: encoding)
            }
            feedPlanned(style)
        }

        /// Puts the planned route under the lines of the route. The style has no layer for it, so the map adds one.
        private func feedPlanned(_ style: MLNStyle) {
            var coordinates = planned.map { CLLocationCoordinate2D(latitude: $0.lat, longitude: $0.lon) }
            let line = coordinates.count > 1 ? MLNPolylineFeature(coordinates: &coordinates, count: UInt(coordinates.count)) : nil
            if let source = style.source(withIdentifier: Self.plannedId) as? MLNShapeSource {
                source.shape = line
                return
            }
            guard let line else { return }
            let source = MLNShapeSource(identifier: Self.plannedId, shape: line)
            style.addSource(source)
            let layer = MLNLineStyleLayer(identifier: Self.plannedId, source: source)
            layer.lineColor = NSExpression(forConstantValue: UIColor(hex: scheme.theme.planned, alpha: 1))
            layer.lineOpacity = NSExpression(forConstantValue: scheme.theme.plannedOpacity)
            layer.lineWidth = NSExpression(forConstantValue: DesignTokens.Map.plannedWidth)
            layer.lineJoin = NSExpression(forConstantValue: "round")
            layer.lineCap = NSExpression(forConstantValue: "round")
            if let first = style.layers.first(where: { ($0 as? MLNForegroundStyleLayer)?.sourceIdentifier == "leveret-route" }) {
                style.insertLayer(layer, below: first)
            } else {
                style.addLayer(layer)
            }
        }

        private static let plannedId = "leveret-planned"

        /// The direction chevron. MapLibre reads a template image as a distance field and gives it the colour of the style.
        private static let chevron: UIImage? = {
            let size = DesignTokens.Map.chevronSize
            let pixels = DesignTokens.Map.chevronAlpha.flatMap { [$0, $0, $0, $0] }
            guard
                let provider = CGDataProvider(data: Data(pixels) as CFData),
                let image = CGImage(
                    width: size, height: size, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: size * 4, space: CGColorSpaceCreateDeviceRGB(),
                    bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue), provider: provider, decode: nil,
                    shouldInterpolate: false, intent: .defaultIntent
                )
            else { return nil }
            return UIImage(cgImage: image, scale: 1, orientation: .up).withRenderingMode(.alwaysTemplate)
        }()

        /// Fits the route with 24 pt of space on each side. A view without a size waits for the map to load.
        private func fit(_ view: MLNMapView) {
            guard view.bounds.width > 0, view.bounds.height > 0, let box = GeoBounds.around(points + planned, paddingDegrees: 0) else { return }
            let bounds = MLNCoordinateBounds(
                sw: CLLocationCoordinate2D(latitude: box.south, longitude: box.west),
                ne: CLLocationCoordinate2D(latitude: box.north, longitude: box.east)
            )
            let inset = LeveretMapView.padding
            view.setVisibleCoordinateBounds(bounds, edgePadding: UIEdgeInsets(top: inset, left: inset, bottom: inset, right: inset), animated: false, completionHandler: nil)
            fitted = true
        }
    }
}

/// What a mark on the route shows.
private enum RouteMarkKind {
    case start
    case finish
    case distance(Int)
}

/// The place of one mark on the route.
private final class RouteMarkAnnotation: MLNPointAnnotation {
    let kind: RouteMarkKind

    init(_ kind: RouteMarkKind, at point: GeoPoint) {
        self.kind = kind
        super.init()
        coordinate = CLLocationCoordinate2D(latitude: point.lat, longitude: point.lon)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }
}

/// A mark in the colours of the map theme: a disc with a ring. The start has a triangle, the finish has a square, and
/// a distance mark has its number.
private final class RouteMarkView: MLNAnnotationView {
    init(kind: RouteMarkKind, theme: DesignTokens.Map.Theme) {
        super.init(annotation: nil, reuseIdentifier: nil)
        isUserInteractionEnabled = false
        switch kind {
        case .start:
            drawEnd(fill: theme.startFill, ink: theme.startInk, shape: RouteMarkStyle.startShape)
        case .finish:
            drawEnd(fill: theme.finishFill, ink: theme.finishInk, shape: RouteMarkStyle.finishShape)
        case let .distance(number):
            drawDisc(
                diameter: RouteMarkStyle.diameter, ring: RouteMarkStyle.ring, fill: theme.distanceFill,
                ink: UIColor(hex: theme.distanceRing, alpha: theme.distanceRingOpacity)
            )
            let label = UILabel(frame: bounds)
            label.text = "\(number)"
            label.font = .systemFont(ofSize: RouteMarkStyle.numberSize, weight: .semibold)
            label.textColor = UIColor(hex: theme.distanceNumber, alpha: 1)
            label.textAlignment = .center
            label.adjustsFontSizeToFitWidth = true
            addSubview(label)
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    private func drawDisc(diameter: CGFloat, ring: CGFloat, fill: UInt32, ink: UIColor) {
        frame = CGRect(x: 0, y: 0, width: diameter, height: diameter)
        backgroundColor = UIColor(hex: fill, alpha: 1)
        layer.cornerRadius = diameter / 2
        layer.borderColor = ink.cgColor
        layer.borderWidth = ring
    }

    private func drawEnd(fill: UInt32, ink: UInt32, shape: (CGPoint) -> CGPath) {
        let inkColour = UIColor(hex: ink, alpha: 1)
        drawDisc(diameter: RouteMarkStyle.endDiameter, ring: RouteMarkStyle.endRing, fill: fill, ink: inkColour)
        layer.zPosition = 1
        let sign = CAShapeLayer()
        sign.path = shape(CGPoint(x: bounds.midX, y: bounds.midY))
        sign.fillColor = inkColour.cgColor
        layer.addSublayer(sign)
    }
}
