<?php
/**
 * /news-confirm/: the "Confirm News Email" page for MFM News.
 *
 * The Approve and Reject buttons in an MFM News review email link here. This
 * page asks the MFM News Apps Script (server to server, with a shared key)
 * about the message, shows Cancel and Confirm, and on Confirm tells the
 * script to approve or reject it. The visitor's browser never opens
 * script.google.com, so being signed in to several Google accounts can't
 * break it.
 *
 * Needs in wp-config.php:
 *   define( 'MFM_NEWS_WEBAPP', 'https://script.google.com/macros/s/…/exec' );
 *   define( 'MFM_NEWS_KEY', '…' );   // the same value as the script's API_KEY
 *
 * @package MFM_Docs
 */

defined( 'ABSPATH' ) || exit;

class MFM_Docs_News_Confirm {

	const NONCE = 'mfm_news_confirm';

	private static bool $is_page = false;

	public static function init(): void {
		add_action( 'init', function () {
			add_rewrite_rule( '^news-confirm/?$', 'index.php?mfm_news_confirm=1', 'top' );
		}, 5 );
		add_filter( 'query_vars', fn( $v ) => array_merge( $v, [ 'mfm_news_confirm' ] ) );
		add_action( 'parse_request', function ( WP $wp ) {
			self::$is_page = ! empty( $wp->query_vars['mfm_news_confirm'] );
		} );
		add_filter( 'pre_handle_404', fn( $handled ) => self::$is_page ? true : $handled );
		add_filter( 'template_include', [ __CLASS__, 'template' ], 99 );
		add_filter( 'document_title_parts', function ( $parts ) {
			if ( self::$is_page ) {
				$parts['title'] = __( 'Confirm News Email', 'mfm-docs' );
			}
			return $parts;
		} );
		add_filter( 'body_class', fn( $c ) => self::$is_page ? array_merge( $c, [ 'mfm-docs-page' ] ) : $c );
		add_filter( 'wp_robots', fn( $r ) => self::$is_page ? array_merge( $r, [ 'noindex' => true, 'nofollow' => true ] ) : $r );
	}

	public static function template( string $template ): string {
		if ( ! self::$is_page ) {
			return $template;
		}
		status_header( 200 );
		nocache_headers();
		global $wp_query;
		$wp_query->is_404 = false;
		return MFM_DOCS_DIR . '/templates/news-confirm-page.php';
	}

	/** The page body: the question, the result of Confirm, or a message. */
	public static function render(): string {
		$req  = 'POST' === ( $_SERVER['REQUEST_METHOD'] ?? 'GET' ) ? $_POST : $_GET; // phpcs:ignore WordPress.Security.NonceVerification
		$args = [
			'a'  => sanitize_key( (string) ( $req['a'] ?? '' ) ),
			'id' => preg_replace( '/[^A-Za-z0-9]/', '', (string) ( $req['id'] ?? '' ) ),
			'r'  => sanitize_email( wp_unslash( (string) ( $req['r'] ?? '' ) ) ),
			's'  => preg_replace( '/[^A-Za-z0-9_-]/', '', (string) ( $req['s'] ?? '' ) ),
		];
		$self = home_url( user_trailingslashit( 'news-confirm' ) );

		ob_start();
		echo '<div class="mfm-docs mfm-docs--feedback mfm-docs--confirm">';
		echo '<div class="mfm-docs__head"><h1 class="mfm-docs__title">' . esc_html__( 'Confirm News Email', 'mfm-docs' ) . '</h1></div>';

		if ( isset( $_GET['cancel'] ) ) {
			self::note( __( 'Nothing was changed. The buttons in your email still work. Please close this page.', 'mfm-docs' ), true );
		} elseif ( 'POST' === ( $_SERVER['REQUEST_METHOD'] ?? 'GET' ) ) {
			if ( ! wp_verify_nonce( (string) ( $_POST['_mfmnonce'] ?? '' ), self::NONCE ) ) {
				self::note( __( 'This page had been open too long. Please use the button in your email again.', 'mfm-docs' ), false );
			} else {
				$res = self::call( 'decide', $args, 90 );
				self::note( (string) ( $res['message'] ?? '' ), ! empty( $res['ok'] ), (string) ( $res['link'] ?? '' ) );
			}
		} else {
			$res = self::call( 'info', $args, 30 );
			if ( 'ask' !== ( $res['state'] ?? '' ) ) {
				self::note( (string) ( $res['message'] ?? '' ), ! empty( $res['ok'] ) );
			} else {
				$approve = 'approve' === $args['a'];
				?>
				<div class="mfm-docs__summary">
					<p class="mfm-docs__summary-subject"><?php echo esc_html( (string) $res['subject'] ); ?></p>
					<p class="mfm-docs__summary-meta"><?php echo esc_html( 'From ' . $res['from'] ); ?><br><?php echo esc_html( (string) $res['received'] ); ?></p>
				</div>
				<p><?php echo esc_html( (string) $res['before'] ); ?><strong><?php echo esc_html( (string) $res['subject'] ); ?></strong><?php echo esc_html( (string) $res['after'] ); ?></p>
				<form method="post" action="<?php echo esc_url( $self ); ?>" class="mfm-docs__form">
					<?php foreach ( $args as $k => $v ) : ?>
						<input type="hidden" name="<?php echo esc_attr( $k ); ?>" value="<?php echo esc_attr( $v ); ?>">
					<?php endforeach; ?>
					<?php wp_nonce_field( self::NONCE, '_mfmnonce' ); ?>
					<p class="mfm-docs__form-actions mfm-docs__confirm-actions">
						<a class="mfm-docs__button mfm-docs__button--outline" href="<?php echo esc_url( add_query_arg( 'cancel', 1, $self ) ); ?>"><?php esc_html_e( 'Cancel', 'mfm-docs' ); ?></a>
						<button type="submit" class="mfm-docs__button<?php echo $approve ? '' : ' mfm-docs__button--stop'; ?>"><?php esc_html_e( 'Confirm', 'mfm-docs' ); ?></button>
					</p>
				</form>
				<?php
			}
		}
		echo '</div>';
		return (string) ob_get_clean();
	}

	/** A result note; "%LINK%" in the text becomes the link. */
	private static function note( string $text, bool $ok, string $link = '' ): void {
		if ( '' === $text ) {
			$text = __( 'Something went wrong. Please try again later, or tell admin@midlothianfriends.org.', 'mfm-docs' );
			$ok   = false;
		}
		$html = esc_html( $text );
		if ( '' !== $link ) {
			$html = str_replace( '%LINK%', sprintf( '<a href="%1$s" target="_blank" rel="noopener">%2$s</a>', esc_url( $link ), esc_html( $link ) ), $html );
		}
		printf( '<p class="mfm-docs__notice mfm-docs__notice--%s">%s</p>', $ok ? 'ok' : 'error', $html ); // phpcs:ignore WordPress.Security.EscapeOutput -- escaped above
	}

	/** Asks the MFM News script; returns its JSON answer as an array. */
	private static function call( string $op, array $args, int $timeout ): array {
		if ( ! defined( 'MFM_NEWS_WEBAPP' ) || ! defined( 'MFM_NEWS_KEY' ) ) {
			MFM_Docs_Log::error( 'MFM_NEWS_WEBAPP or MFM_NEWS_KEY is not defined in wp-config.php.' );
			return [ 'ok' => false, 'message' => __( 'This page isn’t set up yet. Please tell admin@midlothianfriends.org.', 'mfm-docs' ) ];
		}
		$url  = add_query_arg( array_map( 'rawurlencode', $args + [ 'api' => 1, 'op' => $op, 'key' => MFM_NEWS_KEY ] ), MFM_NEWS_WEBAPP );
		$resp = wp_remote_get( $url, [ 'timeout' => $timeout, 'redirection' => 5 ] );
		if ( is_wp_error( $resp ) || 200 !== wp_remote_retrieve_response_code( $resp ) ) {
			MFM_Docs_Log::error( 'MFM News ' . $op . ' failed: ' . ( is_wp_error( $resp ) ? $resp->get_error_message() : wp_remote_retrieve_response_code( $resp ) ) );
			return [ 'ok' => false, 'message' => __( 'Couldn’t reach MFM News just now. Please try again in a few minutes.', 'mfm-docs' ) ];
		}
		$data = json_decode( wp_remote_retrieve_body( $resp ), true );
		return is_array( $data ) ? $data : [ 'ok' => false, 'message' => '' ];
	}
}
