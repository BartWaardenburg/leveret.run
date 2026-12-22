@preconcurrency import MapLibre
import LeveretCore
import SwiftUI
import UIKit

/// A MapLibre map of one route in the Heath style, without rotation or pitch.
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
        private var marks: [RouteMarkAnnotation] = []
        private var packBounds: GeoBounds?
        private var fitted = false

        func update(_ map: LeveretMapView, view: MLNMapView) {
            let routeChanged = map.points != points || map.tones != tones || map.planned != planned
            planned = map.planned
            points = map.points
            tones = map.tones
            packBounds = map.style.packBounds
            if routeChanged || map.unit != unit {
                unit = map.unit
                placeMarks(view)
            }
            view.minimumZoomLevel = packBounds == nil ? 0 : Double(OfflineMaps.zoomLevels.lowerBound)
            guard routeChanged, let style = view.style else { return }
            feed(style)
            fit(view)
        }

        func mapView(_ mapView: MLNMapView, didFinishLoading style: MLNStyle) {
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
            (annotation as? RouteMarkAnnotation).map { RouteMarkView(kind: $0.kind) }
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
                start: places[0], finish: places[1], marks: Array(places.dropFirst(2)), diameter: Double(RouteMarkStyle.diameter)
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
            layer.lineColor = NSExpression(forConstantValue: UIColor(hex: DesignTokens.Palette.ink, alpha: 1))
            layer.lineOpacity = NSExpression(forConstantValue: 0.3)
            layer.lineWidth = NSExpression(forConstantValue: 6)
            layer.lineJoin = NSExpression(forConstantValue: "round")
            layer.lineCap = NSExpression(forConstantValue: "round")
            if let first = style.layers.first(where: { ($0 as? MLNForegroundStyleLayer)?.sourceIdentifier == "leveret-route" }) {
                style.insertLayer(layer, below: first)
            } else {
                style.addLayer(layer)
            }
        }

        private static let plannedId = "leveret-planned"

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

/// A mark in the light colours of the map: a white disc with an ink ring for the start and the finish, with an olive
/// dot in the start, and an ink disc with the number for a distance.
private final class RouteMarkView: MLNAnnotationView {
    init(kind: RouteMarkKind) {
        super.init(annotation: nil, reuseIdentifier: nil)
        let diameter = RouteMarkStyle.diameter
        frame = CGRect(x: 0, y: 0, width: diameter, height: diameter)
        isUserInteractionEnabled = false
        layer.cornerRadius = diameter / 2
        let ink = UIColor(hex: DesignTokens.Palette.ink, alpha: 1)
        switch kind {
        case .start, .finish:
            backgroundColor = UIColor(hex: DesignTokens.Palette.surface, alpha: 1)
            layer.borderColor = ink.cgColor
            layer.borderWidth = RouteMarkStyle.ring
            layer.zPosition = 1
            if case .start = kind {
                let dot = UIView(frame: bounds.insetBy(dx: diameter * 0.31, dy: diameter * 0.31))
                dot.backgroundColor = UIColor(hex: DesignTokens.Palette.olive, alpha: 1)
                dot.layer.cornerRadius = dot.bounds.width / 2
                addSubview(dot)
            }
        case let .distance(number):
            backgroundColor = ink
            let label = UILabel(frame: bounds)
            label.text = "\(number)"
            label.font = .systemFont(ofSize: RouteMarkStyle.numberSize, weight: .bold)
            label.textColor = UIColor(hex: DesignTokens.Palette.paper, alpha: 1)
            label.textAlignment = .center
            label.adjustsFontSizeToFitWidth = true
            addSubview(label)
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }
}
