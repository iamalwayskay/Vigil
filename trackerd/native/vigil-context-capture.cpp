// Narrow KWin ScreenShot2 client owned by Vigil.
#include <QCoreApplication>
#include <QDBusArgument>
#include <QDBusConnection>
#include <QDBusMessage>
#include <QDBusUnixFileDescriptor>
#include <QFile>
#include <QFileInfo>
#include <QImage>
#include <QVariantMap>
#include <QDBusInterface>
#include <QDBusVirtualObject>
#include <QEventLoop>
#include <QTimer>
#include <QTemporaryDir>
#include <QStandardPaths>
#include <QDir>

#include <cerrno>
#include <fcntl.h>
#include <malloc.h>
#include <poll.h>
#include <unistd.h>

namespace {

bool authorizedParent() {
    const qint64 parent = getppid();
    const QString executable = QFileInfo(QStringLiteral("/proc/%1/exe").arg(parent)).canonicalFilePath();
    if (QFileInfo(executable).fileName() != QStringLiteral("trackerd")) return false;
    // KWin grants screenshot permission to this helper; require the tracker
    // owned by this user, without depending on a particular service manager.
    const QFileInfo parentInfo(QStringLiteral("/proc/%1").arg(parent));
    return parentInfo.ownerId() == getuid();
}

class WindowReply final : public QDBusVirtualObject {
public:
    QEventLoop loop;
    QByteArray result;
    QString introspect(const QString &) const override {
        return QStringLiteral("<interface name=\"org.vigil.Collector\"><method name=\"Window\"><arg type=\"s\" direction=\"in\"/></method></interface>");
    }
    bool handleMessage(const QDBusMessage &message, const QDBusConnection &connection) override {
        if (message.interface() != QStringLiteral("org.vigil.Collector") || message.member() != QStringLiteral("Window") || message.arguments().size() != 1) return false;
        result = message.arguments().first().toString().toUtf8();
        connection.send(message.createReply());
        loop.quit();
        return true;
    }
};

int activeWindow() {
    auto bus = QDBusConnection::sessionBus();
    const QString name = QStringLiteral("org.vigil.Collector.p%1").arg(getpid());
    WindowReply receiver;
    if (!bus.registerService(name) || !bus.registerVirtualObject(QStringLiteral("/"), &receiver)) return 4;
    QString runtime = QStandardPaths::writableLocation(QStandardPaths::RuntimeLocation);
    if (runtime.isEmpty()) runtime = QDir::tempPath();
    QTemporaryDir directory(runtime + QStringLiteral("/vigil-window-XXXXXX"));
    if (!directory.isValid()) return 3;
    QFile script(directory.path() + QStringLiteral("/window.js"));
    if (!script.open(QIODevice::WriteOnly)) return 3;
    const QString source = QStringLiteral(
        "var w = workspace.activeWindow || workspace.activeClient; var g = w ? w.frameGeometry : {};"
        "var data = w ? {app:String(w.resourceClass),title:String(w.caption),process_name:String(w.resourceName),pid:w.pid,"
        "focused_output:(w.output && w.output.name) ? String(w.output.name) : (w.screen !== undefined ? String(w.screen) : ''),"
        "geometry:{x:g.x,y:g.y,width:g.width,height:g.height}} : null;"
        "callDBus('%1','/','org.vigil.Collector','Window',JSON.stringify(data));").arg(name);
    script.write(source.toUtf8());
    script.close();
    QDBusInterface scripting(QStringLiteral("org.kde.KWin"), QStringLiteral("/Scripting"), QStringLiteral("org.kde.kwin.Scripting"), bus);
    scripting.setTimeout(500);
    const QString scriptName = QStringLiteral("vigil-window-%1").arg(getpid());
    const QDBusMessage loaded = scripting.call(QStringLiteral("loadScript"), script.fileName(), scriptName);
    if (loaded.type() == QDBusMessage::ErrorMessage || loaded.arguments().isEmpty()) return 4;
    const int id = loaded.arguments().first().toInt();
    if (id < 0) return 4;
    QDBusInterface runnable(QStringLiteral("org.kde.KWin"), QStringLiteral("/Scripting/Script%1").arg(id), QStringLiteral("org.kde.kwin.Script"), bus);
    runnable.setTimeout(500);
    QDBusMessage started = runnable.call(QDBus::Block, QStringLiteral("run"));
    if (started.type() == QDBusMessage::ErrorMessage) {
        QDBusInterface plasma5(QStringLiteral("org.kde.KWin"), QStringLiteral("/%1").arg(id), QStringLiteral("org.kde.kwin.Script"), bus);
        plasma5.setTimeout(500);
        started = plasma5.call(QDBus::Block, QStringLiteral("run"));
    }
    if (started.type() != QDBusMessage::ErrorMessage && receiver.result.isEmpty()) {
        QTimer::singleShot(1200, &receiver.loop, &QEventLoop::quit);
        receiver.loop.exec();
    }
    scripting.call(QStringLiteral("unloadScript"), scriptName);
    bus.unregisterObject(QStringLiteral("/"));
    bus.unregisterService(name);
    if (receiver.result.isEmpty()) return 4;
    return write(STDOUT_FILENO, receiver.result.constData(), receiver.result.size()) == receiver.result.size() ? 0 : 3;
}

bool readExact(int fd, QByteArray &bytes, int timeoutMs) {
    qsizetype offset = 0;
    while (offset < bytes.size()) {
        pollfd watched{fd, POLLIN | POLLHUP, 0};
        int ready;
        do { ready = poll(&watched, 1, timeoutMs); } while (ready < 0 && errno == EINTR);
        if (ready <= 0) return false;
        ssize_t count;
        do { count = read(fd, bytes.data() + offset, bytes.size() - offset); }
        while (count < 0 && errno == EINTR);
        if (count <= 0) return false;
        offset += count;
    }
    return true;
}
}

int main(int argc, char **argv) {
    QCoreApplication app(argc, argv);
    app.setApplicationName("vigil-context-capture");
    if (!authorizedParent()) return 8;
    if (argc == 2 && QByteArray(argv[1]) == "--window") return activeWindow();
    const auto capture = [](const QByteArray &mode, const QByteArray &output) -> int {
        const char *method = mode == "workspace" ? "CaptureWorkspace"
            : mode == "active-window" ? "CaptureActiveWindow" : nullptr;
        if (!method || output.isEmpty() || output.contains('\n')) return 2;

        int pipeFds[2];
        if (pipe2(pipeFds, O_CLOEXEC) != 0) return 3;

        QVariantMap options{{"include-cursor", false}, {"native-resolution", true}};
        auto message = QDBusMessage::createMethodCall(
            "org.kde.KWin.ScreenShot2", "/org/kde/KWin/ScreenShot2",
            "org.kde.KWin.ScreenShot2", QString::fromLatin1(method));
        message << options << QVariant::fromValue(QDBusUnixFileDescriptor(pipeFds[1]));
        const auto reply = QDBusConnection::sessionBus().call(message, QDBus::Block, 3000);
        close(pipeFds[1]);
        if (reply.type() == QDBusMessage::ErrorMessage || reply.arguments().isEmpty()) {
            close(pipeFds[0]);
            return 4;
        }

        const QVariantMap metadata = qdbus_cast<QVariantMap>(reply.arguments().first());
        const int width = metadata.value("width").toInt();
        const int height = metadata.value("height").toInt();
        const int stride = metadata.value("stride").toInt();
        const int format = metadata.value("format").toInt();
        const qint64 byteCount = qint64(stride) * height;
        if (width < 1 || height < 1 || stride < width * 4 ||
            byteCount < 1 || byteCount > 512LL * 1024 * 1024) {
            close(pipeFds[0]);
            return 5;
        }

        bool saved = false;
        {
            QByteArray pixels(qsizetype(byteCount), Qt::Uninitialized);
            const bool complete = readExact(pipeFds[0], pixels, 3000);
            close(pipeFds[0]);
            if (!complete) {
                pixels.clear();
                pixels.squeeze();
                malloc_trim(0);
                return 6;
            }

            const QImage image(reinterpret_cast<const uchar *>(pixels.constData()),
                width, height, stride, QImage::Format(format));
            saved = !image.isNull() && image.save(QString::fromLocal8Bit(output), "PNG");
        }
        // Return the transient full-workspace pixel buffer to the OS immediately
        // instead of holding ~17-30 MB in glibc's heap between captures.
        malloc_trim(0);
        if (!saved) return 7;
        return 0;
    };

    if (argc == 3) return capture(argv[1], argv[2]);
    if (argc != 2 || QByteArray(argv[1]) != "serve") return 2;

    QFile input;
    QFile output;
    if (!input.open(STDIN_FILENO, QIODevice::ReadOnly, QFileDevice::DontCloseHandle) ||
        !output.open(STDOUT_FILENO, QIODevice::WriteOnly, QFileDevice::DontCloseHandle)) return 9;
    while (true) {
        const QByteArray line = input.readLine();
        if (line.isEmpty() && input.atEnd()) break;
        const QByteArray request = line.trimmed();
        const qsizetype separator = request.indexOf('\t');
        const int result = separator > 0
            ? capture(request.left(separator), request.mid(separator + 1)) : 2;
        output.write(result == 0 ? "ok\n" : QByteArray("error ") + QByteArray::number(result) + "\n");
        output.flush();
    }
    return 0;
}
