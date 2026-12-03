CXX ?= c++
PKG_CONFIG ?= pkg-config
QT_PACKAGES = Qt6Core Qt6Gui Qt6DBus
CXXFLAGS ?= -O2 -Wall -Wextra
CPPFLAGS += $(shell $(PKG_CONFIG) --cflags $(QT_PACKAGES))
LDLIBS += $(shell $(PKG_CONFIG) --libs $(QT_PACKAGES))

all: vigil-context-capture
vigil-context-capture: vigil-context-capture.cpp
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) -std=c++17 -fPIC $< -o $@ $(LDFLAGS) $(LDLIBS)
clean:
	rm -f vigil-context-capture
.PHONY: all clean
